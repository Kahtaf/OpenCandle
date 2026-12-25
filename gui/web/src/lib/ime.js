/**
 * True for a keydown that belongs to an input method composing text, such as
 * the Enter that accepts a Japanese or Chinese candidate. Safari ends the
 * composition before that keydown and marks it only with key code 229.
 */
export function isImeKeyDown(event) {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}
