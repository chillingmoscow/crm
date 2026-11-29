/** Placeholder pages left by the one-off Notion task import for pages Notion did not return. */
export function isUnavailableNotionPage(page: { slug: string; title: string }): boolean {
  const sourceId = /^notion-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-([a-f0-9]{31,32})$/.exec(page.slug)?.[1];
  return sourceId !== undefined && page.title === `Недоступная страница · ${sourceId.slice(0, 8)}`;
}
