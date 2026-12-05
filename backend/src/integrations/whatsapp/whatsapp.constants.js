/**
 * Meta WhatsApp Cloud API Constants
 */
const GRAPH_API_VERSION = process.env.WHATSAPP_GRAPH_API_VERSION || 'v21.0';

module.exports = {
  GRAPH_API_VERSION,
  GRAPH_API_BASE: `https://graph.facebook.com/${GRAPH_API_VERSION}`,
  MESSAGE_TYPES: {
    TEXT: 'text',
    DOCUMENT: 'document',
    TEMPLATE: 'template'
  },
  DEFAULT_HEADERS: {
    'Content-Type': 'application/json'
  }
};
