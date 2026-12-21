import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { dmbExtraCustomerAPI } from "@food/api";
import { getCurrentLanguage } from "@/shared/i18n";

/**
 * Home banners set by the admin (Marketing → Banners) for the customer's city. Renders nothing when there are none, so
 * Home has no empty banner area. Several banners slide every 5 seconds and can be swiped.
 */
export function HomeBanners({ zoneId }) {
  const navigate = useNavigate();
  const [banners, setBanners] = useState([]);
  const [index, setIndex] = useState(0);
  const touchX = useRef(null);

  useEffect(() => {
    let alive = true;
    dmbExtraCustomerAPI.banners(zoneId || undefined)
      .then((res) => alive && setBanners(res.data?.banners || []))
      .catch(() => alive && setBanners([]));
    return () => { alive = false; };
  }, [zoneId]);

  useEffect(() => {
    if (banners.length < 2) return undefined;
    const id = setInterval(() => setIndex((i) => (i + 1) % banners.length), 5000);
    return () => clearInterval(id);
  }, [banners.length]);

  if (!banners.length) return null;

  const lang = String(getCurrentLanguage() || "en").slice(0, 2);
  const text = (map) => map?.[lang] || map?.en || "";
  const open = (b) => {
    switch (b.linkType) {
      case "vendor": navigate(`/user/plans?vendor=${encodeURIComponent(b.linkValue)}`); break;
      case "plans": navigate("/user/plans"); break;
      case "single_meal": navigate("/user/select"); break;
      case "pantry": navigate("/user/plans?tab=pantry"); break;
      case "url": if (/^https:\/\//i.test(b.linkValue)) window.open(b.linkValue, "_blank", "noopener,noreferrer"); break;
      default: break;
    }
  };
  const go = (d) => setIndex((i) => (i + d + banners.length) % banners.length);

  return (
    <section
      className="relative overflow-hidden rounded-2xl shadow-xs"
      onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => {
        if (touchX.current === null) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        touchX.current = null;
      }}
    >
      <div className="flex transition-transform duration-500" style={{ transform: `translateX(-${index * 100}%)` }}>
        {banners.map((b) => (
          <button
            key={b._id}
            type="button"
            onClick={() => open(b)}
            className={`relative w-full shrink-0 aspect-[2/1] sm:aspect-[3/1] text-left ${b.linkType === "none" ? "cursor-default" : ""}`}
          >
            <img src={b.imageUrl} alt={text(b.title)} className="absolute inset-0 w-full h-full object-cover" />
            {(text(b.title) || text(b.subtitle)) && (
              <div className="absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-black/60 to-transparent">
                <p className="text-white text-[16px] sm:text-[20px] font-extrabold leading-tight">{text(b.title)}</p>
                {text(b.subtitle) && <p className="text-white/90 text-[12px] sm:text-[14px] font-medium mt-0.5">{text(b.subtitle)}</p>}
              </div>
            )}
          </button>
        ))}
      </div>
      {banners.length > 1 && (
        <div className="absolute bottom-2 right-3 flex gap-1.5">
          {banners.map((b, i) => (
            <span key={b._id} className={`h-1.5 rounded-full transition-all ${i === index ? "w-5 bg-white" : "w-1.5 bg-white/60"}`} />
          ))}
        </div>
      )}
    </section>
  );
}
