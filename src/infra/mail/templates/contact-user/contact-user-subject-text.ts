export function contactUserSubjectTextTemplate(name: string) {
  const trimmed = name.trim()
  return trimmed ? `Boas-vindas ao ApologetIA, ${trimmed}!` : 'Boas-vindas ao ApologetIA'
}
