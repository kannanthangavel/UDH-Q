/**
 * Clean inline SVG vector badges for Indian Bank & Indian UPI Apps
 * (PhonePe, Google Pay, Paytm, UPI) for offline/headless PDF generation.
 */

function getIndianBankLogoSvg({ compact = false } = {}) {
  const h = compact ? 16 : 20;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 124 26" height="${h}" style="display:inline-block;vertical-align:middle;" role="img" aria-label="Indian Bank">
  <rect x="0.5" y="1" width="123" height="24" rx="4" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1"/>
  <g transform="translate(5, 3)">
    <circle cx="10" cy="10" r="9.5" fill="#00338D"/>
    <path d="M10 3.2c2.5 2.1 3.7 4.4 3.4 6.8-.3 2.1-1.7 3.8-3.4 4.9-1.7-1.1-3.1-2.8-3.4-4.9-.3-2.4.9-4.7 3.4-6.8z" fill="#F59E0B"/>
    <path d="M10 6.2c1.4 1.3 2 2.7 1.8 4.1-.2 1.2-.9 2.2-1.8 2.9-.9-.7-1.6-1.7-1.8-2.9-.2-1.4.4-2.8 1.8-4.1z" fill="#FFFFFF"/>
    <path d="M4.2 12.2c1.4 2.8 3.6 4.4 5.8 4.8 2.2-.4 4.4-2 5.8-4.8-.9 3.1-3.1 5.1-5.8 5.4-2.7-.3-4.9-2.3-5.8-5.4z" fill="#E2E8F0"/>
  </g>
  <text x="29" y="16.5" font-family="Noto Sans, Arial, sans-serif" font-size="11" font-weight="800" fill="#00338D" letter-spacing="-0.2">Indian Bank</text>
</svg>`;
}

function getUpiAppsLogosSvg({ compact = false } = {}) {
  const h = compact ? 14 : 18;
  return `<div style="display:flex;align-items:center;gap:${compact ? '5px' : '7px'};flex-wrap:nowrap;">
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
