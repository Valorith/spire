export const isEditingText = (event) =>
  event.target?.isContentEditable ||
  Boolean(event.target?.closest?.('input, textarea, select, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]'));

// Menus remain mounted for their exit animation after focus has returned
// to the scene. Only a still-open popup should consume the next shortcut.
export const hasScenePopup = () => !!document.querySelector(
  ':is([role="dialog"], [role="listbox"], [role="menu"]):not([aria-hidden="true"], [aria-hidden="true"] *)'
);

export const canUseSceneShortcut = (event) =>
  !event.defaultPrevented && !event.repeat && !event.isComposing &&
  !event.ctrlKey && !event.altKey && !event.metaKey &&
  !isEditingText(event) &&
  !hasScenePopup();
