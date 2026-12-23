/** Final snapshot of the meeting with the Markdown export (T28). */
import { useCallback, useMemo, useState } from 'react';
import type { MeetingSnapshot } from '../../application/meetingSnapshot';
import {
  DEFAULT_SECTIONS,
  markdownFileName,
  renderMarkdown,
  type MarkdownSections,
} from '../../integrations/markdown';

export interface MeetingNotesProps {
  snapshot: MeetingSnapshot;
  /** Show the section checkboxes of the export. */
  editable?: boolean;
}

const SECTION_LABELS: Array<{ id: keyof Required<MarkdownSections>; label: string }> = [
  { id: 'header', label: 'Заголовок' },
  { id: 'stage1', label: 'Этап 1' },
  { id: 'stage2', label: 'Этап 2' },
  { id: 'decisions', label: 'Решения' },
  { id: 'comments', label: 'Комментарии' },
  { id: 'changes', label: 'Изменения' },
  { id: 'statistics', label: 'Статистика' },
];

export function MeetingNotes({ snapshot, editable = true }: MeetingNotesProps) {
  const [sections, setSections] = useState<Required<MarkdownSections>>({ ...DEFAULT_SECTIONS });
  const [copied, setCopied] = useState(false);

  const markdown = useMemo(() => renderMarkdown(snapshot, sections), [sections, snapshot]);

  const save = useCallback(() => {
    if (typeof document === 'undefined') return;
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = markdownFileName(snapshot);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [markdown, snapshot]);

  const copy = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(markdown).then(() => setCopied(true)).catch(() => undefined);
    }
  }, [markdown]);

  return (
    <section className="meeting-snapshot" data-testid="meeting-snapshot">
      <h3>Итоги встречи {snapshot.date}</h3>
      <dl className="meeting-snapshot-stats">
        <div>
          <dt>Составных задач</dt>
          <dd data-testid="snapshot-parents">{snapshot.statistics.parents}</dd>
        </div>
        <div>
          <dt>Закрыто подзадач</dt>
          <dd data-testid="snapshot-progress">
            {snapshot.statistics.closedChildren} из {snapshot.statistics.totalChildren} (
            {snapshot.statistics.percent}%)
          </dd>
        </div>
        <div>
          <dt>Обсуждено</dt>
          <dd data-testid="snapshot-discussed">{snapshot.statistics.discussed}</dd>
        </div>
        <div>
          <dt>Сотрудников</dt>
          <dd data-testid="snapshot-employees">{snapshot.statistics.employees}</dd>
        </div>
      </dl>
      {editable ? (
        <div className="meeting-export">
          {SECTION_LABELS.map((section) => (
            <label key={section.id} className="register-columns-item">
              <input
                type="checkbox"
                checked={sections[section.id]}
                data-testid={`snapshot-section-${section.id}`}
                onChange={(e) =>
                  setSections((prev) => ({ ...prev, [section.id]: e.target.checked }))
                }
              />
              {section.label}
            </label>
          ))}
          <button type="button" className="btn" data-testid="snapshot-save" onClick={save}>
            Сохранить .md
          </button>
          <button type="button" className="btn" data-testid="snapshot-copy" onClick={copy}>
            Копировать
          </button>
          {copied ? (
            <span className="muted" data-testid="snapshot-copied">
              Скопировано
            </span>
          ) : null}
        </div>
      ) : null}
      <p className="muted">Личные заметки сотрудников в экспорт не попадают.</p>
      <pre className="meeting-markdown" data-testid="snapshot-markdown">
        {markdown}
      </pre>
    </section>
  );
}
