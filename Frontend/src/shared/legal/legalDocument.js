import { dmbLegalAPI } from "../../services/api";
import { getCurrentLanguage } from "../i18n";

const DOC_TYPE = { terms: "terms_of_service", privacy: "privacy_policy" };
const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The published legal document (Admin → Content → Legal documents) in the reader's language: the same versioned text the
 * apps ask people to accept. Returns { title, html, version } or null when that document has not been published yet (the
 * caller then shows its older page text). The body is plain text, shown with its paragraphs, never as raw HTML.
 */
export const fetchLegalDocument = async (kind) => {
  const docType = DOC_TYPE[kind];
  if (!docType) return null;
  try {
    const res = await dmbLegalAPI.user.document(docType, getCurrentLanguage());
    const doc = res?.data?.document;
    if (!doc || (!doc.body && !doc.contentUrl)) return null;
    const body = doc.body
      ? escapeHtml(doc.body).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, "<br/>")}</p>`).join("")
      : "";
    const link = doc.contentUrl ? `<p><a href="${escapeHtml(doc.contentUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(doc.contentUrl)}</a></p>` : "";
    return { title: doc.title || "", html: body + link, version: doc.version };
  } catch {
    return null;
  }
};
