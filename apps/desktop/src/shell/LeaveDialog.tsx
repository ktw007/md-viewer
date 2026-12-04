import * as Dialog from '@radix-ui/react-dialog';
import { t } from '../i18n/zh-CN';

export function LeaveDialog({
  open,
  onSave,
  onDiscard,
  onCancel,
}: {
  open: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="leave-dialog">
          <Dialog.Title>{t('leaveTitle')}</Dialog.Title>
          <Dialog.Description>{t('leaveDescription')}</Dialog.Description>
          <div className="dialog-actions">
            <button className="button primary" onClick={onSave}>
              {t('save')}
            </button>
            <button className="button" onClick={onDiscard}>
              {t('discard')}
            </button>
            <button className="button" onClick={onCancel}>
              {t('cancel')}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
