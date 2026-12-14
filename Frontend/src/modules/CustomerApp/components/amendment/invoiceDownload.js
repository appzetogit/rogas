import { dmbCustomerAPI } from "@food/api";

/** True inside the mobile app wrapper (Android/iOS WebView), where a blob download is silently ignored. */
export const isAppWebView = () => {
  if (typeof window === "undefined") return false;
  const ua = String(window.navigator?.userAgent || "").toLowerCase();
  return Boolean(window.flutter_inappwebview) || Boolean(window.ReactNativeWebView) || ua.includes("; wv") || ua.includes(" wv)");
};

/** The server's message from a failed blob request (it arrives as a Blob holding JSON). */
const blobErrorText = async (err) => {
  try {
    return JSON.parse(await err?.response?.data?.text?.())?.message || "";
  } catch {
    return err?.response?.data?.message || "";
  }
};

/**
 * Downloads the invoice / receipt PDF of a paid subscription. In a browser it saves the file; in the app it opens a
 * short-lived signed link, which the phone hands to its PDF viewer. Both go through the API client, so an expired
 * session is refreshed instead of failing. Throws an Error with the server's reason (e.g. paid in cash) on failure.
 */
export async function downloadSubscriptionInvoice(subscriptionId, fileName) {
  if (isAppWebView()) {
    let url;
    try {
      url = (await dmbCustomerAPI.invoiceLink(subscriptionId)).data?.url;
    } catch (err) {
      throw new Error(err?.response?.data?.message || "");
    }
    if (!url) throw new Error("");
    const opened = window.open(url, "_blank");
    if (!opened) window.location.href = url;
    return;
  }
  let res;
  try {
    res = await dmbCustomerAPI.downloadInvoice(subscriptionId);
  } catch (err) {
    throw new Error(await blobErrorText(err));
  }
  const objUrl = URL.createObjectURL(res.data);
  const link = document.createElement("a");
  link.href = objUrl;
  link.download = fileName || `Invoice-${subscriptionId}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
}
