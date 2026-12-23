/** Markdown export of a meeting snapshot (T28). Personal notes are excluded by default. */
import { formatRu } from '../domain/model';
import type { MeetingSnapshot } from '../application/meetingSnapshot';

export interface MarkdownSections {
  header?: boolean;
  stage1?: boolean;
  stage2?: boolean;
  decisions?: boolean;
  comments?: boolean;
  changes?: boolean;
  statistics?: boolean;
}

export const DEFAULT_SECTIONS: Required<MarkdownSections> = {
  header: true,
  stage1: true,
  stage2: true,
  decisions: true,
  comments: true,
  changes: true,
  statistics: true,
};

function date(value: string | null): string {
  return value ? formatRu(value) : '—';
}

function line(text: string): string {
  return `- ${text}`;
}

/**
 * Render the snapshot as Markdown. The private notes of the employees are never included:
 * the export contains the common part of the meeting only.
 */
export function renderMarkdown(
  snapshot: MeetingSnapshot,
  sections: MarkdownSections = {},
): string {
  const on = { ...DEFAULT_SECTIONS, ...sections };
  const out: string[] = [];

  if (on.header) {
    out.push(`# Дейли ${date(snapshot.date)}`);
    out.push('');
    out.push(`Завершено: ${snapshot.finishedAt}`);
    out.push('');
  }
  if (on.stage1) {
    out.push('## Этап 1 — ведущие аналитики');
    out.push('');
    for (const block of snapshot.stages.analyst) {
      out.push(`### ${block.leadName}`);
      out.push('');
      for (const parent of block.parents) {
        out.push(
          line(
            `${parent.key ? `${parent.key} · ` : ''}${parent.title} — ${parent.status}, ${
              parent.closedChildren
            }/${parent.totalChildren} (${parent.percent}%), срок ${date(parent.deadline)}`,
          ),
        );
        for (const child of parent.children) {
          out.push(
            line(
              `  ${child.key ? `${child.key} · ` : ''}${child.title} — ${child.status}${
                child.employeeName ? `, ${child.employeeName}` : ''
              }${child.start ? `, ${date(child.start)} — ${date(child.end)}` : ''}`,
            ),
          );
        }
      }
      for (const task of block.standalone) {
        out.push(
          line(`Самостоятельная: ${task.key ? `${task.key} · ` : ''}${task.title} — ${task.status}`),
        );
      }
      out.push('');
    }
  }
  if (on.stage2) {
    out.push('## Этап 2 — команда');
    out.push('');
    for (const group of snapshot.stages.employee) {
      out.push(`### ${group.fullName} (${group.roleName})`);
      if (group.absence) out.push(line(`Отсутствие: ${group.absence}`));
      for (const item of group.items) {
        out.push(
          line(
            `${item.key ? `${item.key} · ` : ''}${item.title} — ${item.status}${
              item.start ? `, ${date(item.start)} — ${date(item.end)}` : ''
            }`,
          ),
        );
      }
      out.push('');
    }
  }
  if (on.decisions) {
    out.push('## Решения');
    out.push('');
    for (const decision of snapshot.decisions) {
      out.push(line(`${decision.discussed ? 'Обсудили' : 'Без обсуждения'}: ${decision.key ?? ''} ${decision.title}`));
    }
    out.push('');
  }
  if (on.comments) {
    out.push('## Комментарии');
    out.push('');
    for (const comment of snapshot.comments) {
      out.push(line(`${comment.scope === 'meeting' ? 'Общая заметка' : 'Комментарий'}: ${comment.body}`));
    }
    if (snapshot.comments.length === 0) out.push('- нет');
    out.push('');
  }
  if (on.changes) {
    out.push('## Изменения');
    out.push('');
    for (const change of snapshot.changes) {
      out.push(line(`${change.at} · ${change.entityKind} · ${change.type}${change.comment ? ` · ${change.comment}` : ''}`));
    }
    if (snapshot.changes.length === 0) out.push('- нет');
    out.push('');
  }
  if (on.statistics) {
    out.push('## Статистика');
    out.push('');
    out.push(line(`Составных задач: ${snapshot.statistics.parents}`));
    out.push(line(`Закрыто подзадач: ${snapshot.statistics.closedChildren} из ${snapshot.statistics.totalChildren} (${snapshot.statistics.percent}%)`));
    out.push(line(`Обсуждено задач: ${snapshot.statistics.discussed}`));
    out.push(line(`Сотрудников в отчёте: ${snapshot.statistics.employees}`));
    out.push('');
  }
  return out.join('\n');
}

/** File name of the export. */
export function markdownFileName(snapshot: MeetingSnapshot): string {
  return `traceteam-daily-${snapshot.date}.md`;
}
