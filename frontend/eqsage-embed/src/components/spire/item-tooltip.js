import { useMainContext } from '../main/context';

// Keyboard navigation leaves focus on the input, not the highlighted option.
export function previewHighlightedItem(Spire, event, item, reason) {
  if (reason === 'keyboard') {
    const id = event?.target?.getAttribute('aria-activedescendant');
    const option = id && document.getElementById(id);
    if (option && item) {
      Spire.previewItem?.(option, item);
    } else {
      Spire.dismissItemPreview?.();
    }
  }
}

// Keep the original row and MUI option elements as the interaction targets.
export function useItemTooltip() {
  const { Spire } = useMainContext();
  return (item, { focusable = false } = {}) => {
    if (!item?.id || item.missing || !Spire?.previewItem) {
      return {};
    }
    const show = event => Spire.previewItem(event.currentTarget, item);
    const hide = event => Spire.dismissItemPreview?.(event.currentTarget);
    return {
      // A selected item sits beside its action button. List rows and search
      // options already have their own keyboard navigation.
      ...(focusable && { tabIndex: 0, role: 'group', 'aria-label': item.name || `Item #${item.id}` }),
      // Scrolling highlighted options under a stationary cursor fires enter
      // and leave. Only actual pointer movement should take over from keys.
      onPointerMove(event) {
        if (!event.buttons && event.pointerType !== 'touch') {
          show(event);
        }
      },
      onPointerLeave: hide,
      onFocus(event) {
        if (event.target === event.currentTarget && event.target.matches(':focus-visible')) {
          show(event);
        }
      },
      onBlur: hide,
    };
  };
}
