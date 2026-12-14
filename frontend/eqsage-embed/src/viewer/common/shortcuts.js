export const isEditingText = (event) =>
  event.target?.isContentEditable ||
  Boolean(event.target?.closest?.('input, textarea, select, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]'));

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
