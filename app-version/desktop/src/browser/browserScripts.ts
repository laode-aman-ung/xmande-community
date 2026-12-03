/**
 * Self-contained JavaScript payloads executed inside the XMANDE Browser <webview>
 * via `webview.executeJavaScript(...)`.
 *
 * Security invariants:
 * - Runs strictly inside the webview's page context and returns plain JSON data;
 *   never exposes `window.xone`, `agentToken`, or any Electron API to the page.
 * - `buildFillFormScript` ONLY fills form input controls (text, textarea, radio,
 *   checkbox, select, date, time). It NEVER clicks submit buttons, NEVER calls
 *   `form.submit()` / `form.requestSubmit()`, NEVER dispatches Enter keys, and leaves
 *   password fields for the user to type.
 * - `buildNextPageScript` presses only a script-driven "Next" button (Google Forms
 *   sections), never a native submit button or anything labelled Submit/Send/Pay.
 */

export interface FillAnswer {
  field: string;
  value: string | boolean | string[];
}

export function buildReadPageScript(maxChars: number): string {
  const cap = Math.max(500, Math.min(30000, Math.floor(maxChars || 15000)));
  return `(() => {
    const url = window.location.href || "";
    const title = document.title || "";
    const raw = (document.body && typeof document.body.innerText === "string")
      ? document.body.innerText
      : "";
    const normalized = raw.replace(/\\r\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
    const truncated = normalized.length > ${cap};
    const text = truncated ? normalized.slice(0, ${cap}) : normalized;
    return { url, title, text, truncated };
  })();`;
}

/**
 * Shared form-field scanner injected into both `list_form_fields` and `fill_form`
 * so field IDs ("f1", "f2", ...) are 100% deterministic across calls.
 * Supports both Google Forms (ARIA listitem/radiogroup/checkbox/listbox/date)
 * and standard HTML forms (<input>, <textarea>, <select>).
 */
const SCAN_FORM_FIELDS_FN = `
function scanFormFields() {
  const fields = [];
  const claimed = new WeakSet();

  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const stripRequiredStar = (s) => clean(s).replace(/\\s*\\*\\s*$/, "").trim();

  const isVisible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const labelFromAria = (el) => {
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy.split(/\\s+/).map((id) => {
        const target = document.getElementById(id);
        return target ? clean(target.textContent) : "";
      }).filter(Boolean);
      if (parts.length) return parts.join(" ");
    }
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel) return clean(ariaLabel);
    return "";
  };

  const labelForNative = (el) => {
    if (el.id) {
      const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lbl) return clean(lbl.textContent);
    }
    const parentLabel = el.closest("label");
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll("input,textarea,select").forEach((n) => n.remove());
      const t = clean(clone.textContent);
      if (t) return t;
    }
    const aria = labelFromAria(el);
    if (aria) return aria;
    if (el.placeholder) return clean(el.placeholder);
    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend) return clean(legend.textContent);
    }
    if (el.name) return clean(el.name);
    return "(unlabeled)";
  };

  const optionLabelForAria = (el) => {
    const dv = el.getAttribute("data-value") || el.getAttribute("data-answer-value");
    if (dv && dv !== "__other_option__") return clean(dv);
    const aria = labelFromAria(el);
    if (aria) return aria;
    const text = clean(el.textContent);
    if (text) return text;
    const parentLabel = el.closest("label");
    if (parentLabel) return clean(parentLabel.textContent);
    return dv === "__other_option__" ? "Other" : "";
  };

  const pushField = (entry) => {
    entry.id = "f" + (fields.length + 1);
    fields.push(entry);
  };

  // --- Pass 1: Google Forms / ARIA question blocks ([role="listitem"]) ---
  const listItems = Array.from(document.querySelectorAll('[role="listitem"]'));
  for (const item of listItems) {
    const heading = item.querySelector('[role="heading"]');
    const isGFormItem = Boolean(heading || item.hasAttribute("data-params"));
    if (!isGFormItem) continue;

    const rawTitle = heading ? clean(heading.textContent) : "";
    const baseLabel = stripRequiredStar(rawTitle) || labelFromAria(item) || "(unlabeled)";
    const itemRequired =
      rawTitle.includes("*") ||
      Boolean(item.querySelector('[aria-required="true"], [required], [aria-label*="Required" i], [aria-label*="Wajib" i]'));

    // 1a. Radio groups (multiple choice, linear scale, multiple-choice grid)
    const radioGroups = Array.from(item.querySelectorAll('[role="radiogroup"]')).filter(isVisible);
    if (radioGroups.length > 0) {
      for (const rg of radioGroups) {
        const radios = Array.from(rg.querySelectorAll('[role="radio"]')).filter(isVisible);
        if (!radios.length) continue;
        radios.forEach((r) => claimed.add(r));
        rg.querySelectorAll("input").forEach((inp) => claimed.add(inp));
        const rowLabel = radioGroups.length > 1 ? clean(rg.getAttribute("aria-label") || "") : "";
        const label = rowLabel && rowLabel !== baseLabel ? baseLabel + " — " + rowLabel : baseLabel;
        const options = radios.map((r) => optionLabelForAria(r)).filter(Boolean);
        const checked = radios.find((r) => r.getAttribute("aria-checked") === "true");
        pushField({
          label,
          type: "radio",
          required: itemRequired || rg.getAttribute("aria-required") === "true",
          options,
          value: checked ? optionLabelForAria(checked) : "",
          _kind: "aria-radio",
          _elements: radios,
        });
      }
      continue;
    }

    // 1b. ARIA checkboxes (Google Forms checkboxes / checkbox grid)
    const ariaCheckboxes = Array.from(item.querySelectorAll('[role="checkbox"]')).filter(isVisible);
    if (ariaCheckboxes.length > 0) {
      ariaCheckboxes.forEach((cb) => claimed.add(cb));
      item.querySelectorAll('input[type="checkbox"]').forEach((inp) => claimed.add(inp));
      const options = ariaCheckboxes.map((cb) => optionLabelForAria(cb)).filter(Boolean);
      const checkedVals = ariaCheckboxes
        .filter((cb) => cb.getAttribute("aria-checked") === "true")
        .map((cb) => optionLabelForAria(cb));
      pushField({
        label: baseLabel,
        type: "checkbox",
        required: itemRequired,
        options,
        value: checkedVals,
        _kind: "aria-checkbox",
        _elements: ariaCheckboxes,
      });
      continue;
    }

    // 1c. ARIA listbox (Google Forms dropdown)
    const listbox = item.querySelector('[role="listbox"]');
    if (listbox && isVisible(listbox)) {
      claimed.add(listbox);
      const optEls = Array.from(listbox.querySelectorAll('[role="option"]')).filter((o) => {
        const dv = o.getAttribute("data-value");
        return dv !== "";
      });
      const options = optEls.map((o) => clean(o.getAttribute("data-value") || o.textContent)).filter(Boolean);
      const selected = optEls.find((o) => o.getAttribute("aria-selected") === "true");
      pushField({
        label: baseLabel,
        type: "select",
        required: itemRequired || listbox.getAttribute("aria-required") === "true",
        options,
        value: selected ? clean(selected.getAttribute("data-value") || selected.textContent) : "",
        _kind: "aria-listbox",
        _element: listbox,
      });
      continue;
    }

    // 1d. Native date / time / textarea / text inputs inside the Google Form item
    const dateInput = item.querySelector('input[type="date"]');
    if (dateInput && isVisible(dateInput)) {
      claimed.add(dateInput);
      pushField({
        label: baseLabel,
        type: "date",
        required: itemRequired || dateInput.required,
        value: dateInput.value || "",
        _kind: "native-input",
        _element: dateInput,
      });
      continue;
    }

    const timeInput = item.querySelector('input[type="time"]');
    if (timeInput && isVisible(timeInput)) {
      claimed.add(timeInput);
      pushField({
        label: baseLabel,
        type: "time",
        required: itemRequired || timeInput.required,
        value: timeInput.value || "",
        _kind: "native-input",
        _element: timeInput,
      });
      continue;
    }

    // Google Forms 3-part date (Year/Month/Day) or 2-part time (Hour/Minute)
    const subInputs = Array.from(item.querySelectorAll('input[type="text"], input[type="number"]')).filter(isVisible);
    if (subInputs.length === 3) {
      const labels = subInputs.map((i) => labelFromAria(i).toLowerCase());
      const yEl = subInputs[labels.findIndex((l) => /year|tahun/.test(l))];
      const mEl = subInputs[labels.findIndex((l) => /month|bulan/.test(l))];
      const dEl = subInputs[labels.findIndex((l) => /day|hari|tanggal/.test(l))];
      if (yEl && mEl && dEl) {
        subInputs.forEach((i) => claimed.add(i));
        const val = yEl.value && mEl.value && dEl.value
          ? yEl.value.padStart(4, "0") + "-" + mEl.value.padStart(2, "0") + "-" + dEl.value.padStart(2, "0")
          : "";
        pushField({
          label: baseLabel,
          type: "date",
          required: itemRequired,
          value: val,
          _kind: "split-date",
          _parts: { year: yEl, month: mEl, day: dEl },
        });
        continue;
      }
    }
    if (subInputs.length === 2) {
      const labels = subInputs.map((i) => labelFromAria(i).toLowerCase());
      const hEl = subInputs[labels.findIndex((l) => /hour|jam/.test(l))];
      const minEl = subInputs[labels.findIndex((l) => /minute|menit/.test(l))];
      if (hEl && minEl) {
        subInputs.forEach((i) => claimed.add(i));
        const val = hEl.value && minEl.value
          ? hEl.value.padStart(2, "0") + ":" + minEl.value.padStart(2, "0")
          : "";
        pushField({
          label: baseLabel,
          type: "time",
          required: itemRequired,
          value: val,
          _kind: "split-time",
          _parts: { hour: hEl, minute: minEl },
        });
        continue;
      }
    }

    const textarea = item.querySelector("textarea");
    if (textarea && isVisible(textarea)) {
      claimed.add(textarea);
      pushField({
        label: baseLabel,
        type: "textarea",
        required: itemRequired || textarea.required,
        value: textarea.value || "",
        _kind: "native-input",
        _element: textarea,
      });
      continue;
    }

    const textInput = item.querySelector(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="file"]):not([type="radio"]):not([type="checkbox"])'
    );
    if (textInput && isVisible(textInput)) {
      claimed.add(textInput);
      const t = (textInput.type || "text").toLowerCase();
      const fieldType = t === "password" ? "password" : "text";
      pushField({
        label: baseLabel,
        type: fieldType,
        required: itemRequired || textInput.required,
        value: fieldType === "password" ? undefined : (textInput.value || ""),
        _kind: "native-input",
        _element: textInput,
      });
      continue;
    }
  }

  // --- Pass 2: Standard HTML form controls not already claimed ---
  const radioGroupsByName = new Map();
  const checkboxGroupsByName = new Map();
  const controls = Array.from(document.querySelectorAll("input, textarea, select"));

  for (const el of controls) {
    if (claimed.has(el) || el.disabled || !isVisible(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const t = (el.type || "text").toLowerCase();
      if (["hidden", "submit", "button", "reset", "image", "file"].includes(t)) continue;
      if (t === "radio") {
        const key = el.name ? "name:" + el.name : "el:" + fields.length + ":" + Math.random();
        if (!radioGroupsByName.has(key)) radioGroupsByName.set(key, []);
        radioGroupsByName.get(key).push(el);
        claimed.add(el);
        continue;
      }
      if (t === "checkbox") {
        if (el.name) {
          if (!checkboxGroupsByName.has(el.name)) checkboxGroupsByName.set(el.name, []);
          checkboxGroupsByName.get(el.name).push(el);
          claimed.add(el);
          continue;
        }
        claimed.add(el);
        pushField({
          label: stripRequiredStar(labelForNative(el)),
          type: "checkbox",
          required: el.required,
          value: Boolean(el.checked),
          _kind: "native-checkbox-single",
          _element: el,
        });
        continue;
      }
      claimed.add(el);
      let fieldType = "text";
      if (t === "password") fieldType = "password";
      else if (["date", "datetime-local", "month", "week"].includes(t)) fieldType = "date";
      else if (t === "time") fieldType = "time";
      pushField({
        label: stripRequiredStar(labelForNative(el)),
        type: fieldType,
        required: el.required || el.getAttribute("aria-required") === "true",
        value: fieldType === "password" ? undefined : (el.value || ""),
        _kind: "native-input",
        _element: el,
      });
    } else if (tag === "textarea") {
      claimed.add(el);
      pushField({
        label: stripRequiredStar(labelForNative(el)),
        type: "textarea",
        required: el.required || el.getAttribute("aria-required") === "true",
        value: el.value || "",
        _kind: "native-input",
        _element: el,
      });
    } else if (tag === "select") {
      claimed.add(el);
      const opts = Array.from(el.options).filter((o) => !(o.disabled && !o.value));
      const options = opts.map((o) => clean(o.textContent || o.value));
      const value = el.multiple
        ? opts.filter((o) => o.selected).map((o) => clean(o.textContent || o.value))
        : (el.selectedIndex >= 0 && el.options[el.selectedIndex]
            ? clean(el.options[el.selectedIndex].textContent || el.options[el.selectedIndex].value)
            : "");
      pushField({
        label: stripRequiredStar(labelForNative(el)),
        type: "select",
        required: el.required || el.getAttribute("aria-required") === "true",
        options,
        value,
        _kind: "native-select",
        _element: el,
      });
    }
  }

  for (const [, radios] of radioGroupsByName.entries()) {
    const first = radios[0];
    const fieldset = first.closest("fieldset");
    const legend = fieldset ? fieldset.querySelector("legend") : null;
    const groupLabel = legend ? clean(legend.textContent) : (first.name || labelForNative(first));
    const options = radios.map((r) => {
      const lbl = labelForNative(r);
      return lbl !== "(unlabeled)" ? lbl : (r.value || "");
    });
    const checkedIdx = radios.findIndex((r) => r.checked);
    pushField({
      label: stripRequiredStar(groupLabel),
      type: "radio",
      required: radios.some((r) => r.required),
      options,
      value: checkedIdx >= 0 ? options[checkedIdx] : "",
      _kind: "native-radio",
      _elements: radios,
    });
  }

  for (const [name, boxes] of checkboxGroupsByName.entries()) {
    if (boxes.length === 1) {
      const box = boxes[0];
      pushField({
        label: stripRequiredStar(labelForNative(box)),
        type: "checkbox",
        required: box.required,
        value: Boolean(box.checked),
        _kind: "native-checkbox-single",
        _element: box,
      });
    } else {
      const fieldset = boxes[0].closest("fieldset");
      const legend = fieldset ? fieldset.querySelector("legend") : null;
      const groupLabel = legend ? clean(legend.textContent) : name;
      const options = boxes.map((b) => {
        const lbl = labelForNative(b);
        return lbl !== "(unlabeled)" ? lbl : (b.value || "");
      });
      const checkedVals = boxes.map((b, i) => (b.checked ? options[i] : null)).filter(Boolean);
      pushField({
        label: stripRequiredStar(groupLabel),
        type: "checkbox",
        required: boxes.some((b) => b.required),
        options,
        value: checkedVals,
        _kind: "native-checkbox-group",
        _elements: boxes,
      });
    }
  }

  return fields;
}
`;

/**
 * On Google pages, which Google account the page is using — so the Assistant can tell the
 * user which account a form will be submitted as. Google shows it as an email next to a
 * "Switch account" link (to accounts.google.com) on Forms, and in the "Google Account: …"
 * label of the account button elsewhere. Returns "" when it can't tell.
 */
const DETECT_GOOGLE_ACCOUNT_FN = `
function detectGoogleAccount() {
  const host = window.location.hostname;
  if (!(host === "google.com" || host.endsWith(".google.com"))) return null;
  const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i;
  for (const el of document.querySelectorAll('[aria-label*="Google Account"], [aria-label*="Akun Google"]')) {
    const m = (el.getAttribute("aria-label") || "").match(EMAIL);
    if (m) return m[0];
  }
  for (const link of document.querySelectorAll('a[href*="accounts.google.com"]')) {
    let box = link.parentElement;
    for (let depth = 0; box && depth < 4; depth++, box = box.parentElement) {
      const m = (box.innerText || "").match(EMAIL);
      if (m) return m[0];
    }
  }
  return "";
}
`;

export function buildListFormFieldsScript(): string {
  return `(() => {
    ${SCAN_FORM_FIELDS_FN}
    ${DETECT_GOOGLE_ACCOUNT_FN}
    const fields = scanFormFields().map((f) => {
      const out = {
        id: f.id,
        label: f.label,
        type: f.type,
        required: Boolean(f.required),
      };
      if (Array.isArray(f.options) && f.options.length > 0) out.options = f.options;
      if (f.type !== "password" && f.value !== undefined) out.value = f.value;
      return out;
    });
    return {
      url: window.location.href || "",
      title: document.title || "",
      fields,
      googleAccount: detectGoogleAccount(),
    };
  })();`;
}

export function buildFillFormScript(answers: FillAnswer[]): string {
  const serialized = JSON.stringify(answers);
  return `(async () => {
    ${SCAN_FORM_FIELDS_FN}
    const fields = scanFormFields();
    const answers = ${serialized};
    const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim().toLowerCase().replace(/\\s*\\*\\s*$/, "");

    const setNativeValue = (el, val) => {
      const proto = el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      el.focus();
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.blur();
    };

    const matchOptionIndex = (options, target) => {
      const want = norm(target);
      if (!want) return -1;
      let idx = options.findIndex((o) => norm(o) === want);
      if (idx !== -1) return idx;
      const partial = options
        .map((o, i) => ({ o: norm(o), i }))
        .filter((x) => x.o.includes(want) || want.includes(x.o));
      return partial.length === 1 ? partial[0].i : -1;
    };

    const findField = (ref) => {
      const want = norm(ref);
      let found = fields.find((f) => norm(f.id) === want);
      if (found) return found;
      found = fields.find((f) => norm(f.label) === want);
      if (found) return found;
      const partials = fields.filter((f) => norm(f.label).includes(want) || want.includes(norm(f.label)));
      return partials.length === 1 ? partials[0] : null;
    };

    const filled = [];
    const failed = [];

    for (const ans of answers) {
      const field = findField(ans.field);
      if (!field) {
        failed.push({ field: ans.field, reason: "field not found" });
        continue;
      }

      try {
        if (field.type === "password") {
          // A web page could talk the Assistant into typing a password somewhere it
          // shouldn't; passwords are always typed by the user.
          failed.push({ field: ans.field, reason: "password fields are left for the user to type" });
          continue;
        }
        if (field._kind === "native-input") {
          setNativeValue(field._element, String(ans.value));
          filled.push({ field: field.id, label: field.label, value: field.type === "password" ? "••••" : String(ans.value) });
        } else if (field._kind === "split-date") {
          const m = String(ans.value).trim().match(/^(\\d{4})-(\\d{1,2})-(\\d{1,2})$/);
          if (!m) {
            failed.push({ field: ans.field, reason: "date must be YYYY-MM-DD" });
            continue;
          }
          setNativeValue(field._parts.year, m[1]);
          setNativeValue(field._parts.month, m[2].padStart(2, "0"));
          setNativeValue(field._parts.day, m[3].padStart(2, "0"));
          filled.push({ field: field.id, label: field.label, value: m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0") });
        } else if (field._kind === "split-time") {
          const m = String(ans.value).trim().match(/^(\\d{1,2}):(\\d{2})$/);
          if (!m) {
            failed.push({ field: ans.field, reason: "time must be HH:MM" });
            continue;
          }
          setNativeValue(field._parts.hour, m[1].padStart(2, "0"));
          setNativeValue(field._parts.minute, m[2]);
          filled.push({ field: field.id, label: field.label, value: m[1].padStart(2, "0") + ":" + m[2] });
        } else if (field._kind === "native-radio") {
          const idx = matchOptionIndex(field.options, String(ans.value));
          if (idx === -1) {
            failed.push({ field: ans.field, reason: "option not found: " + ans.value });
            continue;
          }
          field._elements[idx].click();
          filled.push({ field: field.id, label: field.label, value: field.options[idx] });
        } else if (field._kind === "aria-radio") {
          const idx = matchOptionIndex(field.options, String(ans.value));
          if (idx === -1) {
            failed.push({ field: ans.field, reason: "option not found: " + ans.value });
            continue;
          }
          const el = field._elements[idx];
          if (el.getAttribute("aria-checked") !== "true") el.click();
          filled.push({ field: field.id, label: field.label, value: field.options[idx] });
        } else if (field._kind === "native-checkbox-single") {
          const desired = typeof ans.value === "boolean"
            ? ans.value
            : !["false", "0", "no", "tidak", ""].includes(norm(ans.value));
          if (Boolean(field._element.checked) !== desired) field._element.click();
          filled.push({ field: field.id, label: field.label, value: desired });
        } else if (field._kind === "native-checkbox-group" || field._kind === "aria-checkbox") {
          const wants = Array.isArray(ans.value) ? ans.value.map(String) : [String(ans.value)];
          const matchedIndices = new Set();
          const missing = [];
          for (const w of wants) {
            const idx = matchOptionIndex(field.options, w);
            if (idx === -1) missing.push(w);
            else matchedIndices.add(idx);
          }
          if (missing.length) {
            failed.push({ field: ans.field, reason: "option(s) not found: " + missing.join(", ") });
            continue;
          }
          field._elements.forEach((el, i) => {
            const isChecked = field._kind === "aria-checkbox"
              ? el.getAttribute("aria-checked") === "true"
              : Boolean(el.checked);
            const shouldCheck = matchedIndices.has(i);
            if (isChecked !== shouldCheck) el.click();
          });
          filled.push({
            field: field.id,
            label: field.label,
            value: Array.from(matchedIndices).map((i) => field.options[i]),
          });
        } else if (field._kind === "native-select") {
          const select = field._element;
          const opts = Array.from(select.options);
          const optTexts = opts.map((o) => String(o.textContent || o.value || "").trim());
          const idx = matchOptionIndex(optTexts, String(ans.value));
          if (idx === -1) {
            failed.push({ field: ans.field, reason: "option not found: " + ans.value });
            continue;
          }
          select.value = opts[idx].value;
          select.dispatchEvent(new Event("input", { bubbles: true }));
          select.dispatchEvent(new Event("change", { bubbles: true }));
          filled.push({ field: field.id, label: field.label, value: optTexts[idx] });
        } else if (field._kind === "aria-listbox") {
          const listbox = field._element;
          listbox.click();
          await new Promise((r) => setTimeout(r, 150));
          const allOpts = Array.from(document.querySelectorAll('[role="option"]')).filter((o) => {
            const dv = o.getAttribute("data-value");
            if (dv === "") return false;
            const rect = o.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
          const optTexts = allOpts.map((o) => String(o.getAttribute("data-value") || o.textContent || "").trim());
          const idx = matchOptionIndex(optTexts, String(ans.value));
          if (idx === -1) {
            listbox.click(); // close the dropdown again
            failed.push({ field: ans.field, reason: "option not found: " + ans.value });
            continue;
          }
          allOpts[idx].click();
          await new Promise((r) => setTimeout(r, 80));
          filled.push({ field: field.id, label: field.label, value: optTexts[idx] });
        }
      } catch (err) {
        failed.push({ field: ans.field, reason: err instanceof Error ? err.message : String(err) });
      }
    }

    return {
      url: window.location.href || "",
      title: document.title || "",
      filled,
      failed,
    };
  })();`;
}

/** Presses a multi-page form's "Next" button. Only script-driven buttons qualify (Google
 * Forms' role="button" divs, <button type="button">): a native submit button sends the
 * form to the server, so it's never pressed, whatever its label. */
export function buildNextPageScript(): string {
  return `(async () => {
    const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
    const NEXT = /^(next|berikutnya|selanjutnya|lanjut|lanjutkan|continue)$/i;
    const NEVER = /(submit|kirim|send|selesai|finish|bayar|pay|beli|buy|order|pesan|hapus|delete|daftar|register|confirm|konfirmasi)/i;
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      const st = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
    };
    const isNativeSubmit = (el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === "input") return (el.type || "").toLowerCase() === "submit" || (el.type || "").toLowerCase() === "image";
      if (tag === "button") return (el.getAttribute("type") || "submit").toLowerCase() === "submit";
      return false;
    };
    const candidates = Array.from(document.querySelectorAll('[role="button"], button, input[type="button"]'))
      .filter(isVisible)
      .map((el) => ({ el, label: clean(el.innerText || el.value || el.getAttribute("aria-label")) }))
      .filter((c) => NEXT.test(c.label) && !NEVER.test(c.label) && !isNativeSubmit(c.el));
    if (candidates.length !== 1) {
      return { clicked: false, reason: candidates.length ? "more than one Next button" : "no Next button on this page (it may be the last page)" };
    }
    candidates[0].el.click();
    await new Promise((r) => setTimeout(r, 900));
    const errors = Array.from(document.querySelectorAll('[role="alert"]'))
      .filter(isVisible)
      .map((el) => clean(el.innerText))
      .filter(Boolean);
    return { clicked: true, label: candidates[0].label, errors };
  })();`;
}
