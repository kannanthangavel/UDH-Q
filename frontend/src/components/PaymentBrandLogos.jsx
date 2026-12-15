import React from 'react';

export function IndianBankBadge({ compact = false }) {
  return (
    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-white border border-slate-300 rounded-md shadow-2xs flex-shrink-0">
      <img
        src="/uploads/logos/indian_bank_logo.png"
        alt="Indian Bank"
        className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} rounded object-cover flex-shrink-0`}
      />
      <span className={`${compact ? 'text-[11px]' : 'text-xs'} font-extrabold text-[#034EA2] tracking-tight whitespace-nowrap`}>
        Indian Bank
      </span>
    </div>
  );
}

export function UpiAppsStrip({ compact = false }) {
  const h = compact ? 16 : 19;
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 66 20" height={h} className="block flex-shrink-0" role="img" aria-label="PhonePe">
        <circle cx="9" cy="10" r="8" fill="#5F259F" />
        <text x="9" y="13.3" textAnchor="middle" fontFamily="sans-serif" fontSize="9.5" fontWeight="700" fill="#FFFFFF">पे</text>
        <text x="20" y="13.5" fontFamily="sans-serif" fontSize="9.5" fontWeight="700" fill="#5F259F">PhonePe</text>
      </svg>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 46 20" height={h} className="block flex-shrink-0" role="img" aria-label="G Pay">
        <path d="M13.5 10.2c0-.5 0-.9-.1-1.3H8v2.5h3.1c-.1.7-.6 1.4-1.2 1.8v1.5h2c1.1-1 1.6-2.6 1.6-4.5z" fill="#4285F4" />
        <path d="M8 15.8c1.5 0 2.8-.5 3.8-1.4l-2-1.5c-.5.3-1.1.6-1.8.6-1.4 0-2.6-.9-3-2.2H3v1.6c1 2 2.9 2.9 5 2.9z" fill="#34A853" />
        <path d="M5 11.3c-.1-.3-.2-.8-.2-1.3s.1-.9.2-1.3V7.1H3c-.4.9-.7 1.9-.7 2.9s.3 2 .7 2.9l2-1.6z" fill="#FBBC05" />
        <path d="M8 6.5c.8 0 1.6.3 2.2.8l1.6-1.6C10.8 4.8 9.5 4.2 8 4.2c-2.1 0-4 .9-5 2.9l2 1.6c.4-1.3 1.6-2.2 3-2.2z" fill="#EA4335" />
        <text x="17" y="13.6" fontFamily="sans-serif" fontSize="10.5" fontWeight="700" fill="#3C4043">Pay</text>
      </svg>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 20" height={h} className="block flex-shrink-0" role="img" aria-label="Paytm">
        <text x="1" y="14" fontFamily="sans-serif" fontSize="12" fontWeight="900" letterSpacing="-0.4">
          <tspan fill="#002970">pay</tspan>
          <tspan fill="#00BAF2">tm</tspan>
        </text>
      </svg>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 46 20" height={h} className="block flex-shrink-0" role="img" aria-label="UPI">
        <text x="1" y="14.2" fontFamily="sans-serif" fontSize="12.5" fontWeight="900" fontStyle="italic" fill="#475569" letterSpacing="0.4">UPI</text>
        <polygon points="31,4 37,10 31,16 33.4,10" fill="#F58220" />
        <polygon points="36,4 42,10 36,16 38.4,10" fill="#008D36" />
      </svg>
    </div>
  );
}
