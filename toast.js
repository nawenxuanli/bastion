// Toast: the message bar at the bottom of a window, with its Undo / Redo button (⌘Z / ⇧⌘Z).
const S = require('./state');
const Win = require('./windows');
const Overlays = require('./overlays');

// Shown without taking focus, so typing elsewhere carries on.
function showToast(w, text, action, ms = Win.TOAST_MS) {
  if (!Win.live(w)) return;
  if (S.toastOffer?.w && S.toastOffer.w !== w) Overlays.hideView(S.toastOffer.w, S.toastOffer.w.toastView); // one toast at a time
  S.toastOffer = null; // its button went with it: ⌘Z must not run an offer no longer shown
  const [width, h] = w.win.getContentSize();
  w.win.contentView.addChildView(w.toastView);
  w.toastView.setBounds({ x: Math.round((width - Win.TOAST_W) / 2), y: h - Win.TOAST_H - 16, width: Win.TOAST_W, height: Win.TOAST_H });
  w.toastView.webContents.send('toast', { text, action });
  w.toastView.setVisible(true);
  clearTimeout(S.toastTimer);
  S.toastTimer = setTimeout(() => { S.toastOffer = null; Overlays.hideView(w, w.toastView); }, ms);
}
function offer(w, kind, text, run, label = kind === 'undo' ? 'Undo' : 'Redo', ms) {
  showToast(w, text, label, ms);
  S.toastOffer = { kind, run, w };
}
// After a delete: Undo runs `restore`, then offers Redo, which runs `again` (the delete itself, re-offering Undo).
const offerUndo = (w, text, restore, again) => offer(w, 'undo', text, () => {
  restore();
  offer(Win.live(w) ? w : Win.focusedW(), 'redo', text.replace(/^(Deleted|Cleared)/, 'Restored').replace(/ from history$/, ' to history'), again);
});
function runPending(kind) {
  const p = S.toastOffer;
  if (!p || (kind && p.kind !== kind)) return false;
  clearTimeout(S.toastTimer);
  Overlays.hideView(p.w, p.w.toastView);
  S.toastOffer = null;
  p.run();
  return true;
}

Object.assign(module.exports, { showToast, offer, offerUndo, runPending });
