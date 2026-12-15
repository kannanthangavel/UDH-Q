/**
 * Payment Brand Badges for Indian Bank & Indian UPI Apps
 * (PhonePe, Google Pay, Paytm, UPI) for offline/headless PDF generation.
 */
const fs = require('fs');
const path = require('path');

let cachedIndianBankDataUrl = null;

function getIndianBankLogoDataUrl() {
  if (cachedIndianBankDataUrl !== null) return cachedIndianBankDataUrl;
  const candidates = [
    path.resolve(__dirname, '../../storage/uploads/logos/indian_bank_logo.png'),
    path.resolve(__dirname, '../../../frontend/public/uploads/logos/indian_bank_logo.png')
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        cachedIndianBankDataUrl = `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
        return cachedIndianBankDataUrl;
      }
    } catch {}
  }
  cachedIndianBankDataUrl = '';
  return cachedIndianBankDataUrl;
}

function getIndianBankLogoSvg({ compact = false } = {}) {
  const logoSrc = getIndianBankLogoDataUrl();
  const iconSize = compact ? 18 : 24;
  const fontSize = compact ? 9.5 : 11.5;

  if (logoSrc) {
    return `<div style="display:inline-flex;align-items:center;gap:${compact ? '5px' : '6px'};padding:2px 7px 2px 3px;background:#FFFFFF;border:1px solid #CBD5E1;border-radius:6px;flex-shrink:0;">
  <img src="${logoSrc}" alt="Indian Bank" style="width:${iconSize}px;height:${iconSize}px;border-radius:4px;object-fit:cover;display:block;" />
  <span style="font-family:'Noto Sans',Arial,sans-serif;font-size:${fontSize}px;font-weight:800;color:#034EA2;letter-spacing:-0.2px;white-space:nowrap;">Indian Bank</span>
</div>`;
  }

  return `<span style="font-family:'Noto Sans',Arial,sans-serif;font-size:${fontSize}px;font-weight:800;color:#034EA2;">Indian Bank</span>`;
}

function getUpiAppsLogosSvg({ compact = false } = {}) {
  const h = compact ? 15 : 19;
  return `<div style="display:flex;align-items:center;gap:${compact ? '5px' : '8px'};flex-wrap:nowrap;">
  <!-- PhonePe -->
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 66 20" height="${h}" style="display:block;flex-shrink:0;" role="img" aria-label="PhonePe">
    <circle cx="9" cy="10" r="8" fill="#5F259F"/>
    <text x="9" y="13.3" text-anchor="middle" font-family="Noto Sans, Arial, sans-serif" font-size="9.5" font-weight="700" fill="#FFFFFF">पे</text>
    <text x="20" y="13.5" font-family="Noto Sans, Arial, sans-serif" font-size="9.5" font-weight="700" fill="#5F259F">PhonePe</text>
  </svg>
  <!-- Google Pay -->
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 46 20" height="${h}" style="display:block;flex-shrink:0;" role="img" aria-label="G Pay">
    <path d="M13.5 10.2c0-.5 0-.9-.1-1.3H8v2.5h3.1c-.1.7-.6 1.4-1.2 1.8v1.5h2c1.1-1 1.6-2.6 1.6-4.5z" fill="#4285F4"/>
    <path d="M8 15.8c1.5 0 2.8-.5 3.8-1.4l-2-1.5c-.5.3-1.1.6-1.8.6-1.4 0-2.6-.9-3-2.2H3v1.6c1 2 2.9 2.9 5 2.9z" fill="#34A853"/>
    <path d="M5 11.3c-.1-.3-.2-.8-.2-1.3s.1-.9.2-1.3V7.1H3c-.4.9-.7 1.9-.7 2.9s.3 2 .7 2.9l2-1.6z" fill="#FBBC05"/>
    <path d="M8 6.5c.8 0 1.6.3 2.2.8l1.6-1.6C10.8 4.8 9.5 4.2 8 4.2c-2.1 0-4 .9-5 2.9l2 1.6c.4-1.3 1.6-2.2 3-2.2z" fill="#EA4335"/>
    <text x="17" y="13.6" font-family="Noto Sans, Arial, sans-serif" font-size="10.5" font-weight="700" fill="#3C4043">Pay</text>
  </svg>
  <!-- Paytm -->
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 20" height="${h}" style="display:block;flex-shrink:0;" role="img" aria-label="Paytm">
    <text x="1" y="14" font-family="Noto Sans, Arial, sans-serif" font-size="12" font-weight="900" letter-spacing="-0.4">
      <tspan fill="#002970">pay</tspan><tspan fill="#00BAF2">tm</tspan>
    </text>
  </svg>
  <!-- UPI -->
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 46 20" height="${h}" style="display:block;flex-shrink:0;" role="img" aria-label="UPI">
    <text x="1" y="14.2" font-family="Noto Sans, Arial, sans-serif" font-size="12.5" font-weight="900" font-style="italic" fill="#475569" letter-spacing="0.4">UPI</text>
    <polygon points="31,4 37,10 31,16 33.4,10" fill="#F58220"/>
    <polygon points="36,4 42,10 36,16 38.4,10" fill="#008D36"/>
  </svg>
</div>`;
}

module.exports = {
  getIndianBankLogoSvg,
  getUpiAppsLogosSvg
};
