/**
 * The image of the pairing QR code (review #06).
 *
 * The camera of the phone scans the QR code of the computer, so the screen of
 * the computer shows a real QR image, not only a line of text. The encoder is
 * a small dependency-free QR generator; the value is encoded as bytes and
 * returned as an SVG data URL for the `img` element.
 */
import qrcode from 'qrcode-generator';

/** The SVG image of the QR code as a data URL. */
export function qrDataUrl(text: string, cellSize = 4, margin = 4): string {
  const code = qrcode(0, 'M');
  code.addData(text, 'Byte');
  code.make();
  const svg = code.createSvgTag({ cellSize, margin, scalable: true });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
