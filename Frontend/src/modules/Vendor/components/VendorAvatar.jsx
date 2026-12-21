import React, { useState, useEffect } from 'react';
import { Store } from 'lucide-react';

// The vendor's profile photo, or a placeholder (initials, else a store icon) when none is uploaded
// or the saved URL no longer loads — never a broken image.
export const getProfileImageUrl = (profile) => {
  const img = profile?.profileImage;
  const url = typeof img === 'string' ? img : img?.url;
  return typeof url === 'string' && url.trim() ? url.trim() : '';
};

export default function VendorAvatar({ src, initials, alt = '', iconSize = 20 }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);

  if (src && !failed) {
    return <img src={src} alt={alt} className="w-full h-full object-cover" onError={() => setFailed(true)} />;
  }
  return initials ? <span>{initials}</span> : <Store size={iconSize} aria-hidden="true" />;
}
