const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);
const VALUE_KEYS = /^(?:Arrow|Home|End|Page)/;

// A slider or checkbox keeps focus after it is used. It only needs the keys
// that change its value, so letters and commands still reach the scene.
export const isEditingText = (event) => {
  const { target } = event;
  if (target?.isContentEditable) return true;
  if (target?.tagName === 'INPUT' && NON_TEXT_INPUTS.has(target.type)) {
    return VALUE_KEYS.test(event.key ?? '');
  }
  return Boolean(target?.closest?.('input, textarea, select, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]'));
};

// Menus remain mounted for their exit animation after focus has returned
// to the scene. Only a still-open popup should consume the next shortcut.
export const hasScenePopup = () => Array.from(document.querySelectorAll(
  ':is([role="dialog"], [role="listbox"], [role="menu"]):not([aria-hidden="true"], [aria-hidden="true"] *)'
)).some(popup => popup.getClientRects().length && getComputedStyle(popup).visibility === 'visible');

export const canUseSceneShortcut = (event) =>
  !event.defaultPrevented && !event.repeat && !event.isComposing &&
  !event.ctrlKey && !event.altKey && !event.metaKey &&
  !isEditingText(event) &&
  !hasScenePopup();
