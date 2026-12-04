import { StateEffect, StateField } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

export const compositionEffect = StateEffect.define<{ active: boolean; position: number }>();
export const focusEffect = StateEffect.define<boolean>();
export const previewContext = StateField.define({
  create: () => ({ focused: false, composing: false, position: 0 }),
  update(value, transaction) {
    let next = transaction.docChanged
      ? { ...value, position: transaction.changes.mapPos(value.position, -1) }
      : value;
    for (const effect of transaction.effects) {
      if (effect.is(focusEffect)) next = { ...next, focused: effect.value };
      if (effect.is(compositionEffect))
        next = { ...next, composing: effect.value.active, position: effect.value.position };
    }
    return next;
  },
});
export const focusTracking = EditorView.focusChangeEffect.of((_state, focused) =>
  focusEffect.of(focused),
);
