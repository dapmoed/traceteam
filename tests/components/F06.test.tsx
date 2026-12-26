/**
 * F06 — the answer of the saving must not clear a newer draft.
 *
 * The probe of the review 60393c3: enter A, send it, replace the text with B
 * before the answer and check that B stays in the field and is not lost.
 */
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { EmployeeNotes } from '../../src/features/team/EmployeeNotes';
import { ok, type Command, type Result } from '../../src/application/contracts';
import type { Note } from '../../src/domain/model';

const EMPLOYEE = 'emp-1';

function note(id: string, body: string): Note {
  return {
    id,
    scope: 'employee_private',
    subjectId: EMPLOYEE,
    meetingId: null,
    body,
    createdAt: '2026-12-09T09:00:00Z',
    updatedAt: '2026-12-09T09:00:00Z',
  };
}

describe('F06 the answer of the saving and the draft', () => {
  it('F06 a newer draft is not cleared by the answer of the previous one', async () => {
    let release: ((value: Result<{ rev: number }>) => void) | null = null;
    const sent: Command[] = [];
    render(
      <EmployeeNotes
        employeeId={EMPLOYEE}
        notes={[]}
        dispatch={(command) => {
          sent.push(command);
          return new Promise<Result<{ rev: number }>>((resolve) => {
            release = resolve;
          });
        }}
      />,
    );
    const input = screen.getByTestId('employee-note-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Первый текст' } });
    fireEvent.click(screen.getByTestId('employee-note-save'));
    expect(sent).toHaveLength(1);

    // The user writes the next text before the answer.
    fireEvent.change(input, { target: { value: 'Второй текст' } });
    // The answer is delivered inside act: the reaction of the component has
    // already happened when the state is checked.
    await act(async () => {
      release?.(ok({ rev: 2 }));
    });

    expect(screen.getByTestId('employee-note-input')).toHaveValue('Второй текст');
  });

  it('F06 the draft of the sent version is cleared', async () => {
    let release: ((value: Result<{ rev: number }>) => void) | null = null;
    render(
      <EmployeeNotes
        employeeId={EMPLOYEE}
        notes={[]}
        dispatch={() =>
          new Promise<Result<{ rev: number }>>((resolve) => {
            release = resolve;
          })
        }
      />,
    );
    const input = screen.getByTestId('employee-note-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Первый текст' } });
    fireEvent.click(screen.getByTestId('employee-note-save'));
    await act(async () => {
      release?.(ok({ rev: 2 }));
    });
    expect(screen.getByTestId('employee-note-input')).toHaveValue('');
  });

  it('F06 the editor of an edited note stays open over a newer text', async () => {
    let release: ((value: Result<{ rev: number }>) => void) | null = null;
    const existing = note('note-1', 'Старый текст');
    render(
      <EmployeeNotes
        employeeId={EMPLOYEE}
        notes={[existing]}
        dispatch={() =>
          new Promise<Result<{ rev: number }>>((resolve) => {
            release = resolve;
          })
        }
      />,
    );
    fireEvent.click(screen.getByTestId('employee-note-edit-note-1'));
    const editInput = screen.getByTestId('employee-note-edit-input') as HTMLTextAreaElement;
    fireEvent.change(editInput, { target: { value: 'Правка' } });
    fireEvent.click(screen.getByTestId('employee-note-edit-save'));
    // A newer text is entered while the operation is running.
    fireEvent.change(editInput, { target: { value: 'Правка после ответа' } });
    await act(async () => {
      release?.(ok({ rev: 2 }));
    });
    expect(screen.getByTestId('employee-note-edit-input')).toHaveValue('Правка после ответа');
  });
});

it('G06 success for A cannot close B with identical fields', async () => {
  let release!: () => void;
  render(<EmployeeNotes employeeId={EMPLOYEE} notes={[note('a', 'A'), note('b', 'B')]}
    dispatch={() => new Promise(resolve => { release = () => resolve(ok({ rev: 2 })); })} />);
  const click = (id: string) => fireEvent.click(screen.getByTestId('employee-note-edit-' + id));
  const change = () => fireEvent.change(screen.getByTestId('employee-note-edit-input'), { target: { value: 'same' } });
  click('a');
  change();
  click('save');
  click('b');
  change();
  await act(async () => release());
  expect(screen.getByTestId('employee-note-edit-input')).toHaveValue('same');
});
