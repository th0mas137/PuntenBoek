/**
 * Tiny DOM helpers. Everything is built with createElement/textContent, never innerHTML with data,
 * so user/pupil text can never be interpreted as HTML (XSS-safe by construction).
 */

/**
 * h('tag.class1.class2#id', { attrs, on: { event: fn } }, ...children)
 * attrs: plain attributes; `class`, `dataset`, boolean `disabled/checked/selected/hidden`, `value` are handled.
 */
export function h(sel, attrs, ...children) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    if (attrs != null) children.unshift(attrs);
    attrs = {};
  }
  const [tag, ...rest] = sel.split(/(?=[.#])/);
  const el = document.createElement(tag || 'div');
  for (const r of rest) {
    if (r[0] === '.') el.classList.add(r.slice(1));
    else el.id = r.slice(1);
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach((c) => el.classList.add(c));
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Replace all children of el. */
export function mount(el, ...children) {
  el.replaceChildren();
  return append(el, children);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---- Toasts ----------------------------------------------------------------------------------
export function toast(message, type = 'info', ms = 4000) {
  const t = h('div.toast', { class: type === 'error' ? 'err' : '', role: type === 'error' ? 'alert' : 'status' }, message);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), type === 'error' ? ms * 2 : ms);
}

// ---- Dialogs (native <dialog>: focus trap, Esc, backdrop) --------------------------------------
/**
 * openDialog({ title, body, actions, wide }) → Promise<value>
 * actions: [{ label, value, primary, danger, onClick? }] – onClick may return false (keep open) or a value.
 * Resolves null when closed with Esc / Annuleren.
 */
export function openDialog({ title, body, actions = [{ label: 'Sluiten', value: null }], wide = false }) {
  return new Promise((resolve) => {
    let result = null;
    const dlg = h('dialog', { class: wide ? 'wide' : '', 'aria-label': title },
      h('header', h('h2', title)),
      h('div.body', body),
      h('footer', actions.map((a) => h('button', {
        type: 'button', class: [a.primary && 'primary', a.danger && 'danger'].filter(Boolean).join(' '),
        on: {
          click: async (e) => {
            const btn = e.currentTarget;
            if (a.onClick) {
              btn.disabled = true;
              try {
                const v = await a.onClick();
                if (v === false) return;
                result = v === undefined ? a.value : v;
              } finally { btn.disabled = false; }
            } else result = a.value;
            dlg.close();
          },
        },
      }, a.label))));
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    document.body.append(dlg);
    dlg.showModal();
    (dlg.querySelector('[autofocus]') || dlg.querySelector('input, select, textarea') || dlg.querySelector('footer .primary'))?.focus();
  });
}

export async function confirmDialog(message, { title = 'Bevestigen', ok = 'OK', danger = false } = {}) {
  return (await openDialog({
    title, body: h('p', message),
    actions: [{ label: 'Annuleren', value: false }, { label: ok, value: true, primary: !danger, danger }],
  })) === true;
}

/**
 * formDialog(title, fields, { ok }) → values object or null.
 * fields: [{ name, label, type: 'text'|'date'|'select'|'textarea'|'checkbox', value, options: [{value,label}], required, max, hint }]
 */
export function formDialog(title, fields, { ok = 'Opslaan', wide = false } = {}) {
  const inputs = {};
  const form = h('form', { on: { submit: (e) => { e.preventDefault(); form.closest('dialog').querySelector('footer .primary').click(); } } },
    fields.map((f, i) => {
      let input;
      if (f.type === 'select') {
        input = h('select', { name: f.name }, f.options.map((o) => h('option', { value: String(o.value), selected: String(o.value) === String(f.value) }, o.label)));
      } else if (f.type === 'textarea') {
        input = h('textarea', { name: f.name, maxlength: f.max ?? 2000, value: f.value ?? '' });
      } else if (f.type === 'checkbox') {
        input = h('input', { type: 'checkbox', name: f.name, checked: !!f.value });
        inputs[f.name] = input;
        return h('label.field', input, h('span', f.label));
      } else {
        input = h('input', { type: f.type || 'text', name: f.name, value: f.value ?? '', maxlength: f.max ?? 200, required: f.required, autofocus: i === 0 });
      }
      inputs[f.name] = input;
      return h('label.field', h('span', f.label), input, f.hint && h('small.hint', f.hint));
    }),
    h('button.hidden', { type: 'submit' }));
  return openDialog({
    title, body: form, wide,
    actions: [{ label: 'Annuleren', value: null }, {
      label: ok, primary: true, onClick: () => {
        for (const f of fields) {
          if (f.required && !inputs[f.name].value.trim()) { inputs[f.name].focus(); toast(`${f.label} is verplicht`, 'error'); return false; }
        }
        return Object.fromEntries(fields.map((f) => [f.name, f.type === 'checkbox' ? inputs[f.name].checked : inputs[f.name].value]));
      },
    }],
  });
}
