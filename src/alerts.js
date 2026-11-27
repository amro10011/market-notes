// Alerts — WhatsApp ONLY, via Muse.
// There is NO Telegram anywhere in this project.
// An alert is written to data/alerts-outbox.json; Muse reads that file
// and forwards the message to WhatsApp in the Muse chat. Nothing here
// sends a message directly.
import { dropPct } from './pricing.js';
import { appendOutbox } from './store.js';

export function buildAlertMessage(product, baselineEgp, currentEgp) {
  const drop = dropPct(baselineEgp, currentEgp);
  return (
    `🔻 سعر نزل 30% أو أكتر على أمازون مصر\n` +
    `${product.name}\n` +
    `السعر الأساسي: ${baselineEgp} جنيه\n` +
    `السعر الحالي: ${currentEgp} جنيه\n` +
    `النزول: ${drop.toFixed(1)}%\n` +
    `${product.amazonUrl || ''}`
  );
}

export function emitAlert(product, baselineEgp, currentEgp) {
  const drop = dropPct(baselineEgp, currentEgp);
  const alert = {
    alertedAt: new Date().toISOString(),
    baselineEgp,
    channel: 'whatsapp-via-muse',
    currentEgp,
    dropPct: Number(drop.toFixed(2)),
    message: buildAlertMessage(product, baselineEgp, currentEgp),
    productId: product.id,
    productName: product.name,
    productUrl: product.amazonUrl || '',
  };
  appendOutbox(alert);
  return alert;
}
