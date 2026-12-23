import { useEffect, useRef } from 'react';
import type { Workspace } from '../../domain/model';
import { QuickCreate, type CreateDispatch } from './QuickCreate';

interface QuickCreateDialogProps {
  ws: Workspace;
  dispatch?: CreateDispatch;
  onClose: () => void;
  testId: string;
}

export function QuickCreateDialog({ ws, dispatch, onClose, testId }: QuickCreateDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  return (
    <dialog ref={dialogRef} className="create-modal quick-create-dialog" aria-label="Создание задачи" data-testid={testId}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="create-modal-head">
        <h2>Новая задача</h2>
        <button type="button" className="btn btn-ghost btn-icon create-modal-close" aria-label="Закрыть" onClick={close}>×</button>
      </div>
      <div className="create-modal-body">
        <QuickCreate ws={ws} dispatch={dispatch ?? (async () => ({ ok: false as const, error: { code: 'NO_DISPATCH', message: 'Сохранение недоступно', retryable: false } }))}
          onCreated={close} onCancel={close} />
      </div>
    </dialog>
  );
}
