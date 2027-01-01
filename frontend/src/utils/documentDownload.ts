import api from '../services/api';

/**
 * Fetches an uploaded CRM document through the authenticated /documents/:id/download endpoint
 * and opens it in a new browser tab (falling back to a direct download if popups are blocked).
 */
export async function openAuthenticatedDocument(docId: string, fileName?: string): Promise<void> {
  if (!docId) return;
  try {
    const response = await api.get(`/documents/${encodeURIComponent(docId)}/download`, {
      responseType: 'blob'
    });
    const rawContentType = response.headers?.['content-type'];
    const contentType = typeof rawContentType === 'string' && rawContentType ? rawContentType : 'application/octet-stream';
    const blob = new Blob([response.data], { type: contentType });
    const objectUrl = URL.createObjectURL(blob);

    const win = window.open(objectUrl, '_blank', 'noopener,noreferrer');
    if (!win) {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = fileName || 'document';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }

    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  } catch (err: any) {
    console.error('Failed to open document:', err);
    alert(err?.response?.data?.error || 'Unable to open document. Please check your permissions.');
  }
}
