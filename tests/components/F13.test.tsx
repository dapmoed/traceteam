/**
 * F13, F14 — the phone: the day of the shown load and the hierarchy of the
 * registry.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Phone } from '../../src/app/Phone';
import { makePhoneDemo } from '../../src/dev/phoneDemo';

describe('F13 the day of the shown load in the team', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('F13 the date of the day of the planner is shown next to the total', async () => {
    const ws = makePhoneDemo();
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-team'));
    await waitFor(() => expect(screen.getByTestId('phone-team')).toBeInTheDocument());
    expect(screen.getByTestId('phone-team-load')).toHaveTextContent('9 декабря 2026');
    // The return to the day of the snapshot is available (F13).
    expect(screen.getByTestId('phone-team-today')).toBeInTheDocument();
  });
});

describe('F14 the hierarchy of the registry of the phone', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('F14 the parent shows the lead and the child shows the executor', async () => {
    // A composite task with a lead analyst and two children.
    const base = makePhoneDemo();
    const lead = base.employees[0];
    const parentId = 'task-composite-1';
    const childOne = 'task-child-1';
    const childTwo = 'task-child-2';
    const ws = {
      ...base,
      tasks: [
        {
          id: parentId,
          kind: 'composite' as const,
          parentId: null,
          title: 'Почтовый шлюз',
          description: null,
          jiraKey: 'TT-200',
          position: 10,
          createdAt: '2026-11-16T09:00:00.000Z',
          trashGroupId: null,
        },
        {
          id: childOne,
          kind: 'atomic' as const,
          parentId,
          title: 'SMTP-коннектор',
          description: null,
          jiraKey: 'TT-201',
          position: 11,
          createdAt: '2026-11-16T09:01:00.000Z',
          trashGroupId: null,
        },
        {
          id: childTwo,
          kind: 'atomic' as const,
          parentId,
          title: 'Журнал ошибок',
          description: null,
          jiraKey: 'TT-202',
          position: 12,
          createdAt: '2026-11-16T09:02:00.000Z',
          trashGroupId: null,
        },
        ...base.tasks,
      ],
      composites: [
        ...base.composites,
        {
          taskId: parentId,
          leadAnalystId: lead.id,
          initialDeadline: '2026-12-20',
          deadline: '2026-12-20',
          closedOn: null,
          correctedClosedOn: null,
          deadlineAtClose: null,
        },
      ],
    };
    const composite = ws.tasks[0];
    const children = ws.tasks.filter((task) => task.parentId === composite.id);
    expect(children.length).toBe(2);

    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    await waitFor(() => expect(screen.getByTestId('phone-task-rows')).toBeInTheDocument());

    const parentRow = screen.getByTestId(`phone-registry-row-${composite.jiraKey ?? composite.id}`);
    expect(parentRow).toHaveTextContent('ведущий:');

    // The children are found and marked as nested.
    for (const child of children) {
      const childRow = screen.getByTestId(`phone-registry-row-${child.jiraKey ?? child.id}`);
      expect(childRow).toHaveAttribute('data-depth', '1');
      expect(childRow).toHaveTextContent('↳');
    }
    // The lead of the parent is named.
    expect(parentRow).toHaveTextContent(lead.fullName);
  });
});
