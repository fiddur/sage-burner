import { readDocument } from '../routes/documents.ts'

export const statementForACopy = (): string => {
  const [statement] = /UPDATE grotti_setting SET [^"\\]+/u.exec(readDocument('docs/deploying.md')) ?? []
  if (statement === undefined) throw new Error('docs/deploying.md has no statement for a copy')

  return statement
}
