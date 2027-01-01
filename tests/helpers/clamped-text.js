/**
 * How CSS cuts the text of `locator`: `height` as shown, `lineHeight`, and whether more
 * lines follow (`cut`). It lays the text out once without the limit: WebKit 27 leaves
 * the lines that `line-clamp` cuts out of scrollHeight.
 */
export const clampedText = (locator) =>
  locator.evaluate((node) => {
    const measure = () => node.getBoundingClientRect().height;
    const before = node.getAttribute("style");
    const height = measure();
    node.style.setProperty("display", "block");
    node.style.setProperty("line-clamp", "none");
    node.style.setProperty("-webkit-line-clamp", "none");
    const cut = measure() > height + 1;
    if (before === null) node.removeAttribute("style");
    else node.setAttribute("style", before);
    return { height, lineHeight: parseFloat(getComputedStyle(node).lineHeight), cut };
  });
