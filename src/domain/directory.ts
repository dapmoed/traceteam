/** Directory helpers: assignable employees and validation (T09). */
import type { Employee, ID, Role, Workspace } from './model';

/** C2: returns only active (non-archived) employees available for new assignments. */
export function assignablePeople(ws: Workspace): Employee[] {
  return ws.employees.filter((e) => !e.archivedAt);
}

export function employeeById(ws: Workspace, id: ID): Employee | undefined {
  return ws.employees.find((e) => e.id === id);
}

export function roleById(ws: Workspace, id: ID): Role | undefined {
  return ws.roles.find((r) => r.id === id);
}

export function findEmployeesByFullName(ws: Workspace, fullName: string): Employee[] {
  const norm = fullName.trim().toLowerCase();
  return ws.employees.filter((e) => e.fullName.trim().toLowerCase() === norm);
}

export function validateEmployeeName(name: string): string | null {
  if (!name || name.trim().length === 0) return 'Имя сотрудника не может быть пустым';
  if (name.trim().length > 200) return 'Имя сотрудника слишком длинное';
  return null;
}

export function isEmployeeAssignable(emp: Employee | undefined): boolean {
  return Boolean(emp && !emp.archivedAt);
}
