import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

/**
 * Shared PDF capture helper used by Registration, Renewal, and QR Pass View
 * so downloaded PDFs look identical everywhere.
 */
export async function exportTicketElementAsPdf(
  elementId: string,
  filename: string,
): Promise<boolean> {
  const cardEl = document.getElementById(elementId);
  if (!cardEl) return false;

  try {
    const canvas = await html2canvas(cardEl, {
      scale: 3,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
      onclone: (clonedDoc) => {
        const clonedCard = clonedDoc.getElementById(elementId);
        if (clonedCard) {
          clonedCard.classList.add('pdf-capturing');
        }
      },
    });

    const imgData = canvas.toDataURL('image/png');
    const cardWidthMm = 140;
    const cardHeightMm = (canvas.height * cardWidthMm) / canvas.width;
    const marginMm = 12;
    const pdfPageWidth = cardWidthMm + marginMm * 2;
    const pdfPageHeight = cardHeightMm + marginMm * 2;

    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [pdfPageWidth, pdfPageHeight],
    });

    doc.addImage(imgData, 'PNG', marginMm, marginMm, cardWidthMm, cardHeightMm);
    doc.save(filename);
    return true;
  } catch (err) {
    console.warn('Invoice PDF canvas export failed', err);
    return false;
  }
}

/**
 * Shared single-page A4 print helper used by Registration, Renewal, and QR Pass View.
 */
export function printTicketElement(
  elementId: string,
  iframeId = 'isolated-invoice-print-iframe',
  title = 'Parking Pass Invoice',
): void {
  const cardEl = document.getElementById(elementId);
  if (!cardEl) return;

  const clone = cardEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.no-print').forEach((el) => el.remove());

  let iframe = document.getElementById(iframeId) as HTMLIFrameElement | null;
  if (!iframe) {
    iframe = document.createElement('iframe');
    iframe.id = iframeId;
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
  }

  const doc = iframe.contentWindow?.document;
  if (!doc) return;

  let styles = '';
  document.querySelectorAll('style, link[rel="stylesheet"]').forEach((el) => {
    styles += el.outerHTML;
  });

  doc.open();
  doc.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>${title}</title>
      <meta charset="utf-8">
      
      ${styles}
      <style>
        @page {
          size: A4 portrait;
          margin: 6mm;
        }
        * {
          box-sizing: border-box;
        }
        html, body {
          width: 100% !important;
          height: auto !important;
          margin: 0 !important;
          padding: 0 !important;
          background: #ffffff !important;
          display: flex !important;
          justify-content: center !important;
          align-items: flex-start !important;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        .isolated-print-wrapper {
          width: 100% !important;
          max-width: 138mm !important;
          margin: 0 auto !important;
          padding: 0 !important;
          zoom: 0.78 !important;
        }
        .ticket-card {
          width: 100% !important;
          max-width: 100% !important;
          margin: 0 !important;
          padding: 14px 16px !important;
          box-shadow: none !important;
          border: 1.5px dashed #10b981 !important;
          border-radius: 12px !important;
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        .no-print {
          display: none !important;
        }
      </style>
    </head>
    <body>
      <div class="isolated-print-wrapper">
        ${clone.outerHTML}
      </div>
    </body>
    </html>
  `);
  doc.close();

  setTimeout(() => {
    iframe?.contentWindow?.focus();
    iframe?.contentWindow?.print();
  }, 50);
}
