export const isEditingText = (event) =>
  event.target?.isContentEditable ||
  Boolean(event.target?.closest?.('input, textarea, select, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]'));

export const canUseSceneShortcut = (event) =>
  !event.defaultPrevented && !event.repeat && !event.isComposing &&
  !event.ctrlKey && !event.altKey && !event.metaKey &&
  !isEditingText(event) &&
  !document.querySelector('[role="dialog"], [role="listbox"], [role="menu"]');
