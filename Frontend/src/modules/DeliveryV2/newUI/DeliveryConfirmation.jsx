import { useState, useEffect, useRef } from "react";
import { Phone, MessageSquare, MapPin, CheckCircle, Camera, Check, Clock } from "lucide-react";
import { GoogleMap, useJsApiLoader, Marker } from "@react-google-maps/api";
import { dmbDeliveryAPI, uploadAPI } from "../../../services/api";

import { useTranslation } from "react-i18next";
import useMoney from "@/shared/payments/money";
import { currentGps } from "../utils/currentGps";

const mapContainerStyle = {
  width: "100%",
  height: "100%"
};

const DeliveryConfirmation = ({
  order,
  orders,
  stops,
  onSelectOrder,
  onGoBack,
  onConfirmDelivered,
  onOpenChat,
  onReportIssue
}) => {
  const { t } = useTranslation("driver");
  // A phone number is only offered when the order really has one.
  const dialable = (p) => (String(p || "").replace(/\D/g, "").length >= 6 ? String(p).replace(/[^\d+]/g, "") : null);
  const { money } = useMoney();
  const [pinDigits, setPinDigits] = useState(["", "", "", ""]);
  const [photoCaptured, setPhotoCaptured] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [success, setSuccess] = useState(false);

  // Live Camera states
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStream, setCameraStream] = useState(null);
  const [photoBlob, setPhotoBlob] = useState(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const videoRef = useRef(null);

  // Cash on delivery: the driver must tap "Cash collected" (the exact amount) before the delivery can be confirmed.
  const isCash = order?.paymentMethod === "CASH" && Number(order?.cashAmount) > 0;
  const cashAmount = isCash ? Number(order.cashAmount) : 0;
  const [cashConfirmed, setCashConfirmed] = useState(false);


  useEffect(() => {
    setPinDigits(["", "", "", ""]);
    setPhotoCaptured(false);
    setErrorText("");
    setSuccess(false);

    // Reset camera state
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
    }
    setCameraActive(false);
    setCameraStream(null);
    setPhotoBlob(null);
    if (photoPreviewUrl) {
      URL.revokeObjectURL(photoPreviewUrl);
      setPhotoPreviewUrl(null);
    }
    setUploadingPhoto(false);

    setCashConfirmed(false);
  }, [order?.id]);

  useEffect(() => {
    return () => {
      if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
      }
      if (photoPreviewUrl) {
        URL.revokeObjectURL(photoPreviewUrl);
      }
    };
  }, [cameraStream, photoPreviewUrl]);

  const startCamera = async () => {
    try {
      setErrorText("");
      setPhotoPreviewUrl(null);
      setPhotoBlob(null);
      setPhotoCaptured(false);

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false
      });
      setCameraStream(stream);
      setCameraActive(true);

      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(err => console.error("Error playing video:", err));
        }
      }, 100);
    } catch (err) {
      console.error("Camera access failed:", err);
      setErrorText(t("Camera access denied or unavailable. Please check permissions."));
    }
  };

  const stopCamera = () => {
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      setCameraStream(null);
    }
    setCameraActive(false);
  };

  const capturePhoto = () => {
    if (!videoRef.current) return;
    const canvas = document.createElement("canvas");
    canvas.width = videoRef.current.videoWidth || 640;
    canvas.height = videoRef.current.videoHeight || 480;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);

    canvas.toBlob((blob) => {
      if (blob) {
        setPhotoBlob(blob);
        const url = URL.createObjectURL(blob);
        setPhotoPreviewUrl(url);
        setPhotoCaptured(true);
      }
    }, "image/jpeg", 0.85);

    stopCamera();
  };

  const retakePhoto = () => {
    setPhotoCaptured(false);
    setPhotoBlob(null);
    if (photoPreviewUrl) {
      URL.revokeObjectURL(photoPreviewUrl);
      setPhotoPreviewUrl(null);
    }
    startCamera();
  };


  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
  const { isLoaded, loadError } = useJsApiLoader({
    id: 'google-map-script',
    googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "",
    libraries: ["places", "geometry"]
  });

  const deliveryStops = (orders || [order])
    .filter(o => o && o.status !== "delivered")
    // Only real coordinates are drawn: a stop without a location is left off the map instead of being placed somewhere made up.
    .filter(o => Number.isFinite(Number(o.customerLat)) && Number.isFinite(Number(o.customerLng)) && (Number(o.customerLat) || Number(o.customerLng)))
    .map((o) => ({
      id: o.id,
      name: o.customerName || "",
      address: o.customerAddress || "",
      lat: Number(o.customerLat),
      lng: Number(o.customerLng)
    }));

  const ownStop = deliveryStops.find(s => s.id === order?.id) || deliveryStops[0];
  const center = ownStop ? { lat: ownStop.lat, lng: ownStop.lng } : null;

  const handlePinChange = (index, val) => {
    const cleaned = val.replace(/[^0-9]/g, "").slice(-1);
    const newDigits = [...pinDigits];
    newDigits[index] = cleaned;
    setPinDigits(newDigits);
    setErrorText("");
    if (cleaned && index < 3) {
      const nextInput = document.getElementById(`del-pin-${index + 1}`);
      nextInput?.focus();
    }
  };

  // The proof (PIN or photo) was accepted — for a cash delivery together with "Cash collected", which the server records.
  // What remains is the driver's earning for the drop.
  const cashErrorText = (err) => (err?.response?.data?.code === "CASH_NOT_COLLECTED"
    ? t("Collect {{amount}} in cash and tap \"Cash collected\" first.", { amount: money(err.response.data.details?.amountDue ?? cashAmount) })
    : null);
  const finishAfterProof = async () => {
    try {
      await dmbDeliveryAPI.confirmPayment(order.id, isCash ? "CASH" : "ONLINE");
      onConfirmDelivered(cashAmount);
    } catch (err) {
      console.error(err);
      setErrorText(err.response?.data?.message || t("Error confirming payment on server."));
    }
  };

  const handleConfirm = async () => {
    // Lock the current order as the active selection so live socket updates don't prematurely switch screens
    if (onSelectOrder && order?.id) {
      onSelectOrder(order.id);
    }

    const pinStr = pinDigits.join("");
    const isLiveOrder = /^[0-9a-fA-F]{24}$/.test(order?.id);

    if (isCash && !cashConfirmed) {
      setErrorText(t("Collect {{amount}} in cash and tap \"Cash collected\" first.", { amount: money(cashAmount) }));
      return;
    }
    const cashCollected = isCash ? cashAmount : undefined;

    if (isLiveOrder) {
      if (pinStr.length < 4) {
        setErrorText(t("Please enter the 4-digit customer PIN."));
        return;
      }

      try {
        setErrorText("");
        setSuccess(false);
        const res = await dmbDeliveryAPI.verifyDeliveryPin(order.id, pinStr, await currentGps(), cashCollected);
        if (res.data?.success) {
          await finishAfterProof();
        } else {
          setErrorText(res.data?.message || t("Invalid customer PIN"));
        }
      } catch (err) {
        console.error("Failed to verify delivery PIN:", err);
        setErrorText(cashErrorText(err) || err.response?.data?.message || t("Incorrect PIN or server error."));
      }
    } else {
      // Offline / demo stop: only the stop's own PIN counts, and it is never shown to the driver.
      const expectedPin = order?.deliveryPin && order.deliveryPin !== "----" ? String(order.deliveryPin) : "";
      if (!expectedPin || pinStr !== expectedPin) {
        setErrorText(t("Please enter the correct 4-digit customer PIN."));
        return;
      }
      onConfirmDelivered(cashAmount);
    }
  };

  const getButtonText = () => {
    if (uploadingPhoto) return t("UPLOADING PHOTO...");
    if (success) return t("VERIFIED!");
    return t("Confirm Delivery");
  };

  return <div className="space-y-4 pb-16 animate-fadeIn text-gray-800">
    {
      /* Header Info Bar */
    }
    <div className="flex items-center justify-between bg-white rounded-xl p-3 border border-[#e0e3e0]">
      <button
        onClick={onGoBack}
        className="p-2 -ml-2 rounded-full hover:bg-gray-100 transition-colors"
      >
        <span className="text-[#00604c] font-black text-sm">{t("← Back")}</span>
      </button>
      <div className="text-center">
        <p className="text-[10px] text-[#3e4945] font-extrabold uppercase">{t("Delivery Dropoff")}</p>
        <h2 className="text-sm font-bold text-gray-900">{t("Delivery - Order #")}{order?.orderNumber || order?.id?.slice(-6) || t("Payment")}</h2>
      </div>
      <div className="w-8 h-8" />
    </div>

    {
      /* Map View Frame with Warsaw Background and ETA */
    }
    <div className="relative h-44 w-full rounded-2xl overflow-hidden border border-[#bec9c3] shadow-inner bg-slate-200">
      {isLoaded && !loadError && apiKey && center ? (
        <GoogleMap
          mapContainerStyle={mapContainerStyle}
          center={center}
          zoom={13}
          options={{
            zoomControl: false,
            streetViewControl: false,
            mapTypeControl: false,
            fullscreenControl: false,
            disableDefaultUI: true,
            clickableIcons: false
          }}
        >
          {deliveryStops.map((stop, index) => {
            const isSelected = stop.id === order?.id;
            return (
              <Marker
                key={`stop-${stop.id || index}`}
                position={{ lat: stop.lat, lng: stop.lng }}
                onClick={() => {
                  if (onSelectOrder) {
                    onSelectOrder(stop.id);
                  }
                }}
                icon={{
                  url: isSelected
                    ? `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text x="8" y="32" font-size="32">🟢</text></svg>')}`
                    : `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text x="8" y="32" font-size="32">📍</text></svg>')}`,
                  scaledSize: window.google?.maps?.Size ? new window.google.maps.Size(40, 40) : undefined
                }}
                title={stop.name}
              />
            );
          })}
        </GoogleMap>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-200 text-xs font-semibold text-slate-500 px-6 text-center">
          {t("The map is not available for this stop.")}
        </div>
      )}

      <div className="absolute top-3 left-3 bg-[#00604c] text-white px-3 py-1 rounded-full flex items-center gap-1.5 shadow-md z-10">
        <Clock className="w-3.5 h-3.5" />
        <span className="text-[10px] font-bold uppercase tracking-wider">{t("ETA: 4 min")}</span>
      </div>
    </div>

    {
      /* Customer Contact Card */
    }
    <div className="bg-white border border-[#e0e3e0] rounded-xl p-4 shadow-sm space-y-4">
      <div className="flex justify-between items-start">
        <div>
          <h3 className="font-extrabold text-[#181d1b] text-lg">{order?.customerName || ""}</h3>
          <p className="text-xs text-[#3e4945] flex items-center gap-1 mt-1">
            <MapPin className="w-3.5 h-3.5 text-[#00604c]" />
            {order?.customerAddress || ""}
          </p>
          {center && (
            <p className="text-[10px] text-gray-500 font-semibold mt-0.5 ml-4.5 flex items-center gap-1">
              <span>📍</span>
              <span>{t("Coordinates:")} {center.lat.toFixed(6)}, {center.lng.toFixed(6)}</span>
            </p>
          )}
        </div>

        <div className="flex gap-2">
          {dialable(order?.customerPhone) && (
            <a
              href={`tel:${dialable(order.customerPhone)}`}
              className="w-10 h-10 rounded-full border border-[#00604c] text-[#00604c] flex items-center justify-center hover:bg-gray-50 active:scale-95 transition-transform"
            >
              <Phone className="w-4 h-4" />
            </a>
          )}
          <button
            onClick={onOpenChat}
            className="w-10 h-10 rounded-full border border-[#00604c] text-[#00604c] flex items-center justify-center hover:bg-gray-50 active:scale-95 transition-transform"
          >
            <MessageSquare className="w-4 h-4" />
          </button>
        </div>
      </div>

      {
        /* Note block */
      }
      <div className="bg-[#e5e9e5]/40 p-3.5 rounded-lg border-l-4 border-[#00604c] shadow-xs">
        <p className="text-[10px] font-extrabold text-[#00604c] tracking-wider uppercase mb-1">{t("Door details (flat, floor, door code)")}</p>
        <blockquote className="text-xs font-semibold italic text-[#181d1b] leading-relaxed">
          {order?.customerNote ? `"${order.customerNote}"` : t("No door details given.")}
        </blockquote>
      </div>
    </div>

    {
      /* Cash Collection Banner */
    }
    {isCash && <div className="bg-amber-50 text-amber-900 p-4 rounded-xl border-t-4 border-amber-500 shadow-sm space-y-3">
      <div className="flex items-center gap-3">
        <span className="text-xl">💵</span>
        <div>
          <p className="text-[10px] uppercase font-bold tracking-wider opacity-85">{t("Cash on delivery")}</p>
          <p className="text-base font-extrabold">{t("Collect {{amount}} in cash", { amount: money(cashAmount) })}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => { setCashConfirmed((v) => !v); setErrorText(""); }}
        aria-pressed={cashConfirmed}
        className={`w-full h-12 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all ${cashConfirmed ? "bg-amber-600 text-white" : "bg-white border-2 border-amber-500 text-amber-800"}`}
      >
        {cashConfirmed && <Check className="w-5 h-5 stroke-[3]" />}
        {t("Cash collected ({{amount}})", { amount: money(cashAmount) })}
      </button>
      <p className="text-[11px] text-amber-800">{t("Partial amounts are not accepted. Tap only after you have counted the full amount.")}</p>
    </div>}

    {
      /* Delivery Earnings Banner */
    }
    <div className="bg-[#e8f5e9] text-[#1b5e20] p-4 rounded-xl flex items-center justify-between border-t-4 border-[#4caf50] shadow-sm">
      <div className="flex items-center gap-3">
        <span className="text-xl">💸</span>
        <div>
          <p className="text-[10px] uppercase font-bold tracking-wider opacity-85 text-[#1b5e20]">{t("Delivery Earning")}</p>
          <p className="text-base font-extrabold">{money(order?.riderEarning || 0, { compact: true })}</p>
        </div>
      </div>
      <div className="bg-[#4caf50] text-white px-3 py-1 rounded-full text-xs font-bold shadow-xs">
        {t("EARN")}
      </div>
    </div>

    {
      /* Delivery Proof Container */
    }
    <div className="bg-white border border-[#e0e3e0] rounded-xl p-4 space-y-4 shadow-sm">
      <h3 className="text-xs font-bold text-[#3e4945] uppercase tracking-widest px-1">{t("DELIVERY PROOF")}</h3>

      {
        /* PIN verification input */
      }
      <div className="space-y-2 bg-[#f1f4f1]/50 p-3.5 rounded-xl border border-[#e0e3e0]">
        <p className="text-xs font-bold text-[#3e4945]">{t("Enter customer PIN")}</p>
        <div className="flex justify-between gap-1.5">
          {pinDigits.map((digit, idx) => <input
            key={idx}
            id={`del-pin-${idx}`}
            type="text"
            maxLength={1}
            value={digit}
            onChange={(e) => handlePinChange(idx, e.target.value)}
            className="w-12 h-14 text-center text-xl font-extrabold bg-white border border-[#bec9c3] focus:border-[#00604c] rounded-xl focus:outline-none focus:ring-1 focus:ring-[#00604c]"
            placeholder="•"
          />)}
        </div>
      </div>
    </div>

    {
      /* Warnings & Alerts */
    }
    {errorText && <div className="bg-[#ffdad6] text-[#93000a] text-xs font-bold p-3 rounded-lg border border-red-100 flex items-center gap-2">
      <span className="text-base flex-shrink-0">⚠️</span>
      <span>{errorText}</span>
    </div>}

    {success && <div className="bg-[#e5e9e5] text-[#005140] text-xs font-bold p-3 rounded-lg border border-[#bec9c3] flex items-center gap-2">
      <CheckCircle className="w-5 h-5 flex-shrink-0" />
      <span>{t("Delivery match success! Registering payout update...")}</span>
    </div>}

    {
      /* Confirm Delivered CTA and Problem Trigger */
    }
    <div className="space-y-4">
      <button
        onClick={handleConfirm}
        disabled={uploadingPhoto || success || (isCash && !cashConfirmed)}
        className="w-full h-[52px] bg-[#00604c] hover:bg-[#1f7a63] disabled:opacity-60 text-white font-bold rounded-xl flex items-center justify-center gap-2 transition-transform shadow-md shadow-[#00604c]/25 text-base cursor-pointer"
      >
        {getButtonText()}
        <Check className="w-5 h-5 stroke-[2.5]" />
      </button>

      <div className="text-center">
        <button
          onClick={onReportIssue}
          className="text-xs font-semibold text-[#ba1a1a] hover:underline cursor-pointer"
        >
          {t("Cannot complete delivery? Report failed dropoff")}
        </button>
      </div>
    </div>
  </div>;
};

export {
  DeliveryConfirmation
};
