import { useState, useRef, useEffect } from "react";
import { MapPin, Phone, CheckSquare, Square, Box, AlertTriangle, ArrowLeft, Navigation, CheckCircle } from "lucide-react";
import { GoogleMap, useJsApiLoader, Marker } from "@react-google-maps/api";
import { useDeliveryStore } from "../store/useDeliveryStore";
import { dmbDeliveryAPI } from "../../../services/api";
import { useTranslation } from "react-i18next";
import { currentGps } from "../utils/currentGps";

const mapContainerStyle = {
  width: "100%",
  height: "100%"
};

const PickupVerification = ({
  order,
  onGoBack,
  onConfirmPickup,
  onReportIssue,
  problem = null,
  batchOrders = []
}) => {
  const { t } = useTranslation("driver");
  const { riderLocation } = useDeliveryStore();
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
  const { isLoaded, loadError } = useJsApiLoader({
    id: 'google-map-script',
    googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "",
    libraries: ["places", "geometry"]
  });

  const riderLat = riderLocation?.lat || riderLocation?.latitude;
  const riderLng = riderLocation?.lng || riderLocation?.longitude;

  const vendorLat = order?.vendorLat || 28.7041;
  const vendorLng = order?.vendorLng || 77.1025;

  const mapCenter = riderLat && riderLng
    ? { lat: Number(riderLat), lng: Number(riderLng) }
    : { lat: Number(vendorLat), lng: Number(vendorLng) };

  // Unknown until the phone reports its position (no made-up figures). Metric units: the platform runs in the EU.
  let distanceStr = "";
  let etaStr = "";

  if (riderLat && riderLng && order?.vendorLat && order?.vendorLng) {
    const getHaversineDistance = (lat1, lon1, lat2, lon2) => {
      const R = 6371e3; // meters
      const phi1 = lat1 * Math.PI / 180;
      const phi2 = lat2 * Math.PI / 180;
      const deltaPhi = (lat2 - lat1) * Math.PI / 180;
      const deltaLambda = (lon2 - lon1) * Math.PI / 180;

      const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
        Math.cos(phi1) * Math.cos(phi2) *
        Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

      return R * c;
    };

    const meters = getHaversineDistance(riderLat, riderLng, order?.vendorLat, order?.vendorLng);
    const distance = meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
    const durationMins = Math.max(1, Math.round(meters / 400)); // ~24 km/h in city traffic
    distanceStr = t("{{distance}} away", { distance });
    etaStr = t("ETA {{count}} min", { count: durationMins });
  }

  const handleNavigate = () => {
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${vendorLat},${vendorLng}`, "_blank");
  };

  // One manifest line per customer order in this pickup (two customers of the same vendor and slot = two lines), so the driver
  // checks every box before leaving. Without the order list, one line with the total number of boxes.
  const buildItems = () => {
    if (batchOrders.length) {
      return batchOrders.map((o) => ({
        id: o.id,
        name: [o.orderNumber, o.customerName].filter(Boolean).join(" · ") || (o.type === "pantry" ? t("Pantry items") : t("Meal Boxes")),
        quantity: o.type === "pantry" ? (o.itemCount || 1) : (o.boxCount || 1),
        isPantry: o.type === "pantry",
        checked: false
      }));
    }
    return order?.items || [{ id: 1, name: t("Meal Boxes"), quantity: order?.boxCount || 0, checked: false }];
  };
  const [items, setItems] = useState(buildItems);
  // The route loads after this screen opens: the manifest follows the real orders when they arrive.
  const manifestKey = batchOrders.map((o) => `${o.id}:${o.boxCount}`).join(",") + `|${order?.boxCount}`;
  useEffect(() => {
    setItems(buildItems());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifestKey]);
  const [pinDigits, setPinDigits] = useState(["", "", "", ""]);
  const [showError, setShowError] = useState(false);
  const [success, setSuccess] = useState(false);
  const inputsRef = useRef([]);
  const toggleCheck = (id) => {
    setItems(
      items.map(
        (item) => item.id === id ? { ...item, checked: !item.checked } : item
      )
    );
    setShowError(false);
  };
  const allChecked = items.every((item) => item.checked);
  const handlePinChange = (index, val) => {
    const cleaned = val.replace(/[^0-9]/g, "").slice(-1);
    const newDigits = [...pinDigits];
    newDigits[index] = cleaned;
    setPinDigits(newDigits);
    setShowError(false);
    if (cleaned && index < 3) {
      inputsRef.current[index + 1]?.focus();
    }
  };
  const handleKeyDown = (index, e) => {
    if (e.key === "Backspace" && !pinDigits[index] && index > 0) {
      const newDigits = [...pinDigits];
      newDigits[index - 1] = "";
      setPinDigits(newDigits);
      inputsRef.current[index - 1]?.focus();
    }
  };
  const [isVerifying, setIsVerifying] = useState(false);
  // A problem reported at this vendor that stops the collection until support clears it. "Check again" asks the server.
  const [blocked, setBlocked] = useState(Boolean(problem?.blocking));
  useEffect(() => { setBlocked(Boolean(problem?.blocking)); }, [problem?.blocking, problem?.reason]);
  const handleConfirm = async () => {
    if (blocked) return;
    const finalPin = pinDigits.join("");
    if (finalPin.length === 4) {
      if (!allChecked) {
        setShowError(t("Please check all package manifest items first!"));
        return;
      }
      try {
        setIsVerifying(true);
        // Pass vendorId and slot for the new direct-to-vendor flow
        const vendorId = order?.vendorId || null;
        const slot = order?.slot || order?.deliverySlot || null;
        const res = await dmbDeliveryAPI.verifyCollectionPin(finalPin, await currentGps(), vendorId, slot);
        if (res.data?.success) {
          setSuccess(true);
          setTimeout(() => {
            onConfirmPickup();
          }, 1000);
        } else {
          setShowError(res.data?.message || t("Invalid Collection PIN"));
        }
      } catch (err) {
        if (err.response?.data?.code === "PICKUP_BLOCKED") setBlocked(true);
        setShowError(err.response?.data?.message || t("Invalid Collection PIN"));
      } finally {
        setIsVerifying(false);
      }
    } else {
      setShowError(t("Please enter the 4-digit PIN"));
    }
  };

  return <div className="space-y-4 pb-16 animate-fadeIn text-gray-800">
    {blocked && (
      <div className="bg-[#ffdad6] text-[#93000a] p-3 rounded-xl border border-[#ba1a1a]/30 text-xs font-bold space-y-2">
        <p>{t("A problem was reported for this pickup. You cannot collect the order until support clears it or releases you. Support has been told.")}</p>
        <button onClick={() => setBlocked(false)} className="underline">{t("Check again")}</button>
      </div>
    )}
    {!blocked && problem && !problem.blocking && (
      <div className="bg-amber-50 text-amber-800 p-3 rounded-xl border border-amber-200 text-xs font-bold">
        {t("Support and the vendor have been told about the problem. You can collect the order as soon as it is handed over.")}
      </div>
    )}
    {
      /* Header Info Banner containing back navigation button */
    }
    <div className="flex items-center justify-between bg-white rounded-xl p-3 border border-[#e0e3e0]">
      <button
        onClick={onGoBack}
        className="p-2 -ml-2 rounded-full hover:bg-gray-100 transition-colors"
      >
        <ArrowLeft className="w-5 h-5 text-[#00604c]" />
      </button>
      <div className="text-center">
        <p className="text-[10px] text-[#3e4945] font-extrabold uppercase">{t("Vendor Pickup")}</p>
        <h2 className="text-sm font-bold text-gray-900">{order?.vendorName || ""}</h2>
      </div>
      <div className="w-5 h-5" /> {
        /* spacer */
      }
    </div>

    {
      /* Map View Frame */
    }
    <div className="relative h-48 w-full bg-[#e3e3de] rounded-2xl overflow-hidden border border-[#bec9c3]">
      {isLoaded && !loadError && apiKey ? (
        <GoogleMap
          mapContainerStyle={mapContainerStyle}
          center={mapCenter}
          zoom={14}
          onLoad={(mapInstance) => {
            if (window.google) {
              const bounds = new window.google.maps.LatLngBounds();
              if (riderLat && riderLng) bounds.extend({ lat: Number(riderLat), lng: Number(riderLng) });
              if (vendorLat && vendorLng) bounds.extend({ lat: Number(vendorLat), lng: Number(vendorLng) });
              mapInstance.fitBounds(bounds);
            }
          }}
          options={{
            zoomControl: false,
            streetViewControl: false,
            mapTypeControl: false,
            fullscreenControl: false,
            disableDefaultUI: true,
            clickableIcons: false
          }}
        >
          {riderLat && riderLng && (
            <Marker
              position={{ lat: Number(riderLat), lng: Number(riderLng) }}
              title={t("Your Location")}
              icon={{
                url: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text x="8" y="32" font-size="32">🏍️</text></svg>')}`
              }}
            />
          )}
          {vendorLat && vendorLng && (
            <Marker
              position={{ lat: Number(vendorLat), lng: Number(vendorLng) }}
              title={order?.vendorName || t("Vendor Location")}
              onClick={handleNavigate}
              icon={{
                url: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text x="8" y="32" font-size="32">🏪</text></svg>')}`
              }}
            />
          )}
        </GoogleMap>
      ) : (
        <div className="absolute inset-0 bg-gray-200 flex items-center justify-center text-gray-500 font-bold">
          {t("Loading Map...")}
        </div>
      )}

      {distanceStr && (
      <div className="absolute bottom-3 left-3 right-3 flex justify-between items-center bg-white/95 backdrop-blur-sm p-3 rounded-xl border border-[#bec9c3] shadow-sm z-10">
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 bg-[#00604c] rounded-full inline-block" />
          <span className="text-xs font-bold text-gray-900">{distanceStr}</span>
        </div>
        <div className="flex items-center gap-2 text-[#00604c] font-bold text-xs">
          <span>{etaStr}</span>
        </div>
      </div>
      )}
    </div>

    {
      /* Vendor Detail Card */
    }
    <div className="bg-white rounded-2xl border border-[#bec9c3] p-4 shadow-sm space-y-3">
      <div className="flex justify-between items-start">
        <div>
          <h3 className="font-extrabold text-gray-900 text-lg">{order?.vendorName || ""}</h3>
          <p className="text-xs text-[#5d5f5b] flex items-center gap-1 mt-1">
            <MapPin className="w-3.5 h-3.5 text-[#00604c]" />
            {order?.pickupAddress || order?.vendorAddress || ""}
          </p>
        </div>
        <span className="bg-[#9ef3d7] text-[#005140] px-3 py-1 rounded-full text-[10px] font-bold tracking-wider">
          {t("READY FOR PICKUP")}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 pt-1">
        <button
          onClick={handleNavigate}
          className="flex items-center justify-center gap-2 bg-[#00604c] text-white h-11 rounded-lg text-xs font-bold active:scale-95 transition-transform"
        >
          <Navigation className="w-4 h-4 fill-white" />
          {t("NAVIGATE")}
        </button>
        {String(order?.vendorPhone || "").replace(/\D/g, "").length >= 6 && (
          <a
            href={`tel:${String(order.vendorPhone).replace(/[^\d+]/g, "")}`}
            className="flex items-center justify-center gap-2 border border-[#00604c] text-[#00604c] h-11 rounded-lg text-xs font-bold active:scale-95 transition-transform"
          >
            <Phone className="w-4 h-4" />
            {t("CALL VENDOR")}
          </a>
        )}
      </div>
    </div>

    {
      /* Manifest Section */
    }
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-xs font-bold text-[#3e4945] uppercase tracking-widest">
          {t("LOAD MANIFEST ({{length}} ITEMS)", { length: items.length })}
        </h3>
        <Box className="w-4 h-4 text-[#3e4945]" />
      </div>

      <div className="space-y-2">
        {items.map((item) => <div
          key={item.id}
          onClick={() => toggleCheck(item.id)}
          className={`bg-white border rounded-xl p-4 flex items-center gap-4 cursor-pointer transition-colors ${item.checked ? "border-[#00604c] bg-[#9ef3d7]/5" : "border-[#bec9c3]"}`}
        >
          <div className="flex-shrink-0">
            {item.checked ? <CheckSquare className="w-5 h-5 text-[#00604c]" /> : <Square className="w-5 h-5 text-gray-400" />}
          </div>
          <div className="flex-1">
            <p className="text-xs font-bold text-gray-900 leading-snug">{item.name}</p>
            <p className="text-[10px] text-[#5d5f5b] mt-0.5">{item.isPantry ? t("Quantity: {{quantity}} pantry item(s)", { quantity: item.quantity }) : t("Quantity: {{quantity}}x packs", { quantity: item.quantity })}</p>
          </div>
        </div>)}
      </div>
    </div>

    {
      /* PIN Verification Frame */
    }
    <div className="bg-white border-t-4 border-[#00604c] rounded-2xl p-5 shadow-sm border-x border-b border-[#bec9c3] space-y-4">
      <h3 className="font-extrabold text-gray-900 text-sm tracking-wide">{t("ENTER COLLECTION PIN")}</h3>

      <div className="flex justify-between gap-2">
        {pinDigits.map((digit, idx) => <input
          key={idx}
          ref={(el) => {
            inputsRef.current[idx] = el;
          }}
          type="text"
          maxLength={1}
          value={digit}
          onChange={(e) => handlePinChange(idx, e.target.value)}
          onKeyDown={(e) => handleKeyDown(idx, e)}
          className="w-14 h-14 text-center text-2xl font-black bg-[#ebefeb] border border-[#bec9c3] focus:border-[#00604c] rounded-xl focus:outline-none"
          placeholder="•"
        />)}
      </div>

      {
        /* Live Errors Alert Banner matching the Wrong PIN screenshot strictly */
      }
      {showError && <div className="flex items-center gap-2 bg-[#ffdad6] text-[#93000a] p-3 rounded-xl border border-[#ffdad6] shadow-xs">
        <AlertTriangle className="w-5 h-5 text-[#ba1a1a] flex-shrink-0" />
        <p className="text-xs font-bold leading-tight">
          {typeof showError === 'string' ? showError : (!allChecked ? t("Please check all package manifest items first!") : t("Wrong PIN. Please verify with the vendor."))}
        </p>
      </div>}

      {success && <div className="flex items-center gap-2 bg-[#9ef3d7] text-[#005140] p-3 rounded-xl border border-[#bec9c3]">
        <CheckCircle className="w-5 h-5 text-[#00604c] flex-shrink-0" />
        <p className="text-xs font-bold leading-tight">{t("PIN verified successfully! Confirming pickup...")}</p>
      </div>}

      <button
        disabled={isVerifying}
        onClick={handleConfirm}
        className={`w-full h-12 rounded-xl text-sm font-bold uppercase transition-all flex items-center justify-center ${allChecked && pinDigits.join("").length === 4 ? "bg-[#00604c] hover:bg-[#1f7a63] text-white cursor-pointer shadow-md" : "bg-gray-200 text-gray-400 cursor-not-allowed border border-gray-300"}`}
      >
        {isVerifying ? t("VERIFYING...") : (success ? t("PICKED UP!") : t("CONFIRM PICKUP"))}
      </button>

      {
        /* Cannot deliver trigger */
      }
      <div className="text-center pt-1 border-t border-gray-100">
        <button
          onClick={onReportIssue}
          className="text-xs font-semibold text-[#ba1a1a] hover:underline"
        >
          {t("Problems at merchant? Cannot pickup orders")}
        </button>
      </div>
    </div>
  </div>;
};
export {
  PickupVerification
};
