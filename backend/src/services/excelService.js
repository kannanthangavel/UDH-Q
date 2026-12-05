const xlsx = require('xlsx');
const { computeFileHash } = require('../utils/security');
const { db, logAudit } = require('../db/database');

const REQUIRED_HEADERS = ['item name', 'sale rate'];
const EXPECTED_COLUMNS = ['S.No', 'Item Name', 'Sale Rate', 'DPL', 'Purc Rate', 'HSN/SAC', 'Main Unit', 'Cost'];

function parseWorkbook(fileBuffer, originalFilename, userId = null) {
  const fileHash = computeFileHash(fileBuffer);
  const wb = xlsx.read(fileBuffer, { type: 'buffer' });

  const result = {
    filename: originalFilename,
    fileHash,
    sheetsFound: wb.SheetNames,
    sections: {},
    errors: [],
    warnings: [],
    totalRows: 0,
    validRows: 0
  };

  // Check for PAINTS and ACCESS worksheets
  let hasPaintSheet = false;
  let hasAccessSheet = false;

  for (const sheetName of wb.SheetNames) {
    const upper = sheetName.toUpperCase();
    let sectionType = null;
    if (upper.includes('PAINT')) {
      sectionType = 'PAINTS';
      hasPaintSheet = true;
    } else if (upper.includes('ACCESS')) {
      sectionType = 'ACCESS';
      hasAccessSheet = true;
    }

    if (!sectionType) continue;

    const sheet = wb.Sheets[sheetName];
    const rawRows = xlsx.utils.sheet_to_json(sheet, { header: 1 });
    result.totalRows += rawRows.length;

    // Detect header row dynamically
    let headerRowIdx = -1;
    let headerCols = [];

    for (let i = 0; i < Math.min(15, rawRows.length); i++) {
      const row = rawRows[i] || [];
      const rowText = row.map(c => String(c || '').trim().toLowerCase()).join(' | ');
      if (REQUIRED_HEADERS.every(h => rowText.includes(h))) {
        headerRowIdx = i;
        headerCols = row.map(c => String(c || '').trim());
        break;
      }
    }

    if (headerRowIdx === -1) {
      result.errors.push(`Worksheet "${sheetName}" is missing required header row containing "Item Name" and "Sale Rate".`);
      continue;
    }

    // Map column indices
    const colMap = {};
    headerCols.forEach((col, idx) => {
      const lower = col.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (lower.includes('sno') || lower === 's' || lower === 'no') colMap.s_no = idx;
      else if (lower.includes('itemname') || lower.includes('product') || lower.includes('description')) colMap.item_name = idx;
      else if (lower.includes('salerate') || lower.includes('salesrate') || lower.includes('mrp')) colMap.sale_rate = idx;
      else if (lower.includes('dpl')) colMap.dpl = idx;
      else if (lower.includes('purcrate') || lower.includes('purchaserate') || lower.includes('buyrate')) colMap.purc_rate = idx;
      else if (lower.includes('hsn') || lower.includes('sac')) colMap.hsn_sac = idx;
      else if (lower.includes('mainunit') || lower.includes('unit') || lower.includes('uom')) colMap.main_unit = idx;
      else if (lower.includes('cost')) colMap.cost = idx;
    });

    if (colMap.item_name === undefined || colMap.sale_rate === undefined) {
      result.errors.push(`Worksheet "${sheetName}" could not map Item Name or Sale Rate column indices.`);
      continue;
    }

    // Extract items
    const validItems = [];
    let skippedCount = 0;

    for (let r = headerRowIdx + 1; r < rawRows.length; r++) {
      const row = rawRows[r];
      if (!row || !row.length) continue;

      const itemName = String(row[colMap.item_name] || '').trim();
      if (!itemName) {
        skippedCount++;
        continue;
      }

      const saleRate = parseFloat(row[colMap.sale_rate]) || 0;
      const sNo = colMap.s_no !== undefined ? (parseInt(row[colMap.s_no], 10) || (validItems.length + 1)) : (validItems.length + 1);
      const dpl = colMap.dpl !== undefined ? (parseFloat(row[colMap.dpl]) || 0) : 0;
      const purcRate = colMap.purc_rate !== undefined ? (parseFloat(row[colMap.purc_rate]) || 0) : 0;
      const hsnSac = colMap.hsn_sac !== undefined ? String(row[colMap.hsn_sac] || '').trim() : '';
      const mainUnit = colMap.main_unit !== undefined ? String(row[colMap.main_unit] || 'Nos').trim() : 'Nos';
      const cost = colMap.cost !== undefined ? (parseFloat(row[colMap.cost]) || 0) : 0;

      validItems.push({
        s_no: sNo,
        item_name: itemName,
        details: '',
        sale_rate: saleRate,
        dpl,
        purc_rate: purcRate,
        hsn_sac: hsnSac,
        main_unit: mainUnit,
        cost,
        section: sectionType
      });
    }

    result.sections[sectionType] = {
      sheetName,
      headerRowIndex: headerRowIdx + 1,
      headers: headerCols,
      itemCount: validItems.length,
      skippedCount,
      preview: validItems.slice(0, 10),
      items: validItems
    };

    result.validRows += validItems.length;
  }

  if (!hasPaintSheet && !hasAccessSheet) {
    result.errors.push('No "PAINTS" or "ACCESS" worksheets found in the workbook. Please ensure the Excel file contains these sheets.');
  }

  // Check if file hash was already imported by this user
  const existingImport = userId
    ? db.prepare('SELECT id, filename, import_timestamp FROM import_history WHERE file_hash = ? AND user_id = ?').get(fileHash, userId)
    : db.prepare('SELECT id, filename, import_timestamp FROM import_history WHERE file_hash = ?').get(fileHash);
  if (existingImport) {
    result.warnings.push(`Notice: This exact rate sheet file was previously imported on ${existingImport.import_timestamp} as "${existingImport.filename}". Re-importing will create a new active version while keeping prior versions.`);
    result.isDuplicate = true;
    result.previousImport = existingImport;
  } else {
    result.isDuplicate = false;
  }

  return result;
}

function commitImport(parsedData, user, options = {}) {
  if (!parsedData || (parsedData.errors && parsedData.errors.length > 0)) {
    throw new Error('Cannot commit invalid rate sheet: ' + (parsedData?.errors?.join(', ') || 'Invalid workbook'));
  }

  const userId = user?.id;
  if (!userId) {
    throw new Error('Authenticated user ID is required to commit a price list.');
  }

  const { storedFile = null, priceListName = null } = options;
  let totalImported = 0;
  const sectionSummary = {};
  const paintsCount = parsedData.sections?.PAINTS?.items?.length || 0;
  const accessCount = parsedData.sections?.ACCESS?.items?.length || 0;
  const totalCount = paintsCount + accessCount;

  if (totalCount === 0) {
    throw new Error('Parsed workbook contains 0 valid product rows.');
  }

  const cleanName = (priceListName || parsedData.filename || 'Price List')
    .replace(/\.(xlsx|xls|csv)$/i, '')
    .trim()
    .slice(0, 120) || 'Price List';

  let createdPriceListId = null;
  let nextVersion = 1;

  const insertProduct = db.prepare(`
    INSERT INTO products (
      user_id, price_list_id, s_no, item_name, details, sale_rate, dpl, purc_rate, hsn_sac, main_unit, cost,
      section, source_filename, import_timestamp, is_active, version, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 1, 1, datetime('now'))
  `);

  const transaction = db.transaction(() => {
    const verRow = db.prepare('SELECT COALESCE(MAX(version), 0) as maxVer FROM price_lists WHERE user_id = ?').get(userId);
    nextVersion = (verRow?.maxVer || 0) + 1;

    // Archive prior active price list versions for THIS user without deleting history
    db.prepare(`
      UPDATE price_lists
      SET is_active = 0,
          status = CASE WHEN status = 'deleted' THEN 'deleted' ELSE 'archived' END,
          updated_at = datetime('now')
      WHERE user_id = ? AND is_active = 1
    `).run(userId);

    // Deactivate products of prior versions for THIS user (they remain preserved under their price_list_id)
    db.prepare(`
      UPDATE products
      SET is_active = 0, updated_at = datetime('now')
      WHERE user_id = ? AND is_active = 1
    `).run(userId);

    for (const [section, data] of Object.entries(parsedData.sections || {})) {
      sectionSummary[section] = data.items?.length || 0;
    }

    const plRes = db.prepare(`
      INSERT INTO price_lists (
        user_id, name, original_filename, file_id, file_hash, version, is_active, status,
        item_count, paints_count, access_count, section_summary, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).run(
      userId,
      cleanName,
      parsedData.filename,
      storedFile?.id || null,
      parsedData.fileHash || storedFile?.file_hash || null,
      nextVersion,
      totalCount,
      paintsCount,
      accessCount,
      JSON.stringify(sectionSummary)
    );
    createdPriceListId = Number(plRes.lastInsertRowid);

    for (const [, data] of Object.entries(parsedData.sections || {})) {
      for (const item of (data.items || [])) {
        insertProduct.run(
          userId,
          createdPriceListId,
          item.s_no,
          item.item_name,
          item.details || '',
          item.sale_rate,
          item.dpl || 0,
          item.purc_rate || 0,
          item.hsn_sac || '',
          item.main_unit || 'Nos',
          item.cost || 0,
          item.section,
          parsedData.filename
        );
        totalImported++;
      }
    }

    // Insert into import_history
    const historyResult = db.prepare(`
      INSERT INTO import_history (
        user_id, price_list_id, file_id, file_size, mime_type, version, status,
        filename, file_hash, imported_by, rows_processed, rows_imported, rows_skipped, section_summary
      )
      VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId,
      createdPriceListId,
      storedFile?.id || null,
      storedFile?.file_size || null,
      storedFile?.mime_type || null,
      nextVersion,
      parsedData.filename,
      parsedData.fileHash,
      user?.name || 'Administrator',
      parsedData.validRows || totalImported,
      totalImported,
      0,
      JSON.stringify(sectionSummary)
    );

    db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES ('skip_auto_seed', '1', datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')
    `).run();

    // Record in audit_logs
    logAudit(
      userId,
      user?.email || 'unknown@udhayam.com',
      user?.role || 'staff',
      'IMPORT_RATE_SHEET',
      'PRICE_LIST',
      createdPriceListId,
      `Imported price list "${parsedData.filename}" (v${nextVersion}, import #${historyResult.lastInsertRowid}): ${totalImported} products. Summary: ${JSON.stringify(sectionSummary)}`
    );
  });

  transaction();

  return {
    success: true,
    priceListId: createdPriceListId,
    version: nextVersion,
    name: cleanName,
    filename: parsedData.filename,
    fileId: storedFile?.id || null,
    fileUrl: storedFile?.id ? `/api/files/${storedFile.id}/download` : null,
    storageProvider: storedFile?.storage_provider || null,
    totalProcessed: parsedData.validRows || totalImported,
    totalImported,
    totalUpdated: 0,
    sectionSummary
  };
}

module.exports = {
  parseWorkbook,
  commitImport
};
