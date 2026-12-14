/**
 * The menu entry a path belongs to: the longest href that is the path or a parent of it, so
 * /procurement/amc lights up AMC and not the Procurement dashboard at /procurement.
 */
export function activeHref(pathname: string, hrefs: string[]): string | null {
  let best: string | null = null;
  for (const href of hrefs) {
    if ((pathname === href || pathname.startsWith(href + "/")) && (!best || href.length > best.length)) best = href;
  }
  return best;
}
