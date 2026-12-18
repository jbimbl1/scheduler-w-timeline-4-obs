// Small yes / no question on a native <dialog> (focus trap, Esc and the
// inert page behind it come with the element). Styles: "confirm dialog" in
// app.css.
let seq = 0;

// Resolves true when the action was confirmed, false on cancel or Esc.
// The promise also carries .close(), for a question that answered itself.
export function confirmDialog({ title, body = '', confirm = 'OK', cancel = 'Cancel', danger = true }) {
  const id = `confirm-${++seq}`;
  const dlg = document.createElement('dialog');
  dlg.className = 'confirm';
  dlg.setAttribute('role', 'alertdialog');
  dlg.setAttribute('aria-labelledby', `${id}-title`);
  dlg.setAttribute('aria-describedby', `${id}-body`);
  // titles can carry names from files or OBS: text only, never markup
  const h = document.createElement('h2');
  h.id = `${id}-title`;
  h.textContent = title;
  const p = document.createElement('p');
  p.id = `${id}-body`;
  p.textContent = body;
  const foot = document.createElement('div');
  foot.className = 'confirm-foot';
  const no = document.createElement('button');
  no.type = 'button';
  no.className = 'btn';
  no.textContent = cancel;
  const yes = document.createElement('button');
  yes.type = 'button';
  yes.className = `btn ${danger ? 'danger-fill' : 'primary'}`;
  yes.textContent = confirm;
  foot.append(no, yes);
  dlg.append(h, p, foot);
  document.body.append(dlg);

  let done;
  let settled = false;
  const promise = new Promise((resolve) => { done = resolve; });
  const finish = (answer) => {
    if (settled) return;
    settled = true;
    dlg.close(); // gives the focus back to the opener
    setTimeout(() => dlg.remove(), 200); // after the closing transition
    done(answer);
  };
  no.onclick = () => finish(false);
  yes.onclick = () => finish(true);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
  dlg.addEventListener('close', () => finish(false));
  // Keys pressed in the question must not reach the shortcuts behind it.
  dlg.addEventListener('keydown', (e) => {
    e.stopPropagation();
    // handled here as well: Chrome skips 'cancel' without a prior user action
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  promise.close = () => finish(false);

  dlg.showModal();
  no.focus(); // the safe button, also when Enter is still held down
  return promise;
}
