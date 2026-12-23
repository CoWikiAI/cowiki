/**
 * Blocks text selection across the page while a pointer drag (such as a column
 * resize) is in progress, and returns a function that restores it.
 *
 * Release Safari and the macOS WKWebView ignore the unprefixed `user-select`,
 * so the prefixed property is set as well. `selectstart` is blocked too, since
 * some selections begin before the style change takes effect.
 */
export function suppressTextSelection(cursor: string): () => void {
  const { style } = document.body;
  const previous = {
    cursor: style.cursor,
    userSelect: style.getPropertyValue('user-select'),
    webkitUserSelect: style.getPropertyValue('-webkit-user-select'),
  };
  style.cursor = cursor;
  style.setProperty('user-select', 'none');
  style.setProperty('-webkit-user-select', 'none');
  window.getSelection()?.removeAllRanges();
  const blockSelection = (event: Event) => event.preventDefault();
  document.addEventListener('selectstart', blockSelection, true);
  return () => {
    document.removeEventListener('selectstart', blockSelection, true);
    style.cursor = previous.cursor;
    style.setProperty('user-select', previous.userSelect);
    style.setProperty('-webkit-user-select', previous.webkitUserSelect);
  };
}
