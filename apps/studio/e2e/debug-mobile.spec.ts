import { test } from "./fixtures";
import { waitForStudioReady } from "./helpers";

test("debug small controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 890 });
  await page.addInitScript(() => {
    window.localStorage.setItem("studio.setupDismissed", "1");
    window.localStorage.setItem("studio.layout.leftDrawerOpen", "true");
    window.localStorage.setItem("studio.guidedTour.v1", "dismissed");
  });
  await page.goto("/?flags=firstRunWizard:off");
  await waitForStudioReady(page);

  const info = await page.evaluate(() => {
    function rulesFor(el: Element): string[] {
      const out: string[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule && el.matches(rule.selectorText)) {
            out.push(`${(rule.parentRule as CSSConditionRule | null)?.conditionText ?? ""} {${rule.style.cssText}}`);
          } else if (rule instanceof CSSMediaRule) {
            for (const inner of Array.from(rule.cssRules)) {
              if (inner instanceof CSSStyleRule && el.matches(inner.selectorText)) {
                out.push(`@media ${rule.conditionText} {${inner.style.cssText}}`);
              }
            }
          }
        }
      }
      return out;
    }

    const pick = (sel: string) => document.querySelector<HTMLElement>(sel);
    const card = pick(".starter-picker__card");
    const list = pick(".starter-picker__list");
    const attach = pick(".composer__attach");
    const send = pick(".composer__send");
    const link = pick(".composer__starter--link");
    const quiet = document.querySelector<HTMLElement>(".quiet-action");
    const pickerCard = card
      ? Array.from(card.querySelectorAll<HTMLElement>("*")).map((el) => {
          const cs = getComputedStyle(el);
          return {
            cls: el.className,
            display: cs.display,
            h: cs.height,
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            overflow: cs.overflow,
            text: (el.textContent ?? "").trim().slice(0, 40),
          };
        })
      : null;

    const describe = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName,
        cls: el.className,
        html: el.outerHTML.slice(0, 400),
        rect: [Math.round(r.width), Math.round(r.height), Math.round(r.x), Math.round(r.y)],
        width: cs.width,
        height: cs.height,
        minWidth: cs.minWidth,
        minHeight: cs.minHeight,
        maxWidth: cs.maxWidth,
        maxHeight: cs.maxHeight,
        padding: cs.padding,
        fontSize: cs.fontSize,
        display: cs.display,
        flexDirection: cs.flexDirection,
        flexWrap: cs.flexWrap,
        flex: cs.flex,
        flexBasis: cs.flexBasis,
        flexGrow: cs.flexGrow,
        flexShrink: cs.flexShrink,
        alignItems: cs.alignItems,
        justifyContent: cs.justifyContent,
        position: cs.position,
        overflow: cs.overflow,
        rowGap: cs.rowGap,
        columnGap: cs.columnGap,
        gridTemplateRows: cs.gridTemplateRows,
        gridAutoRows: cs.gridAutoRows,
        ancestors: (() => {
          const out: string[] = [];
          let node: Element | null = el.parentElement;
          while (node && out.length < 6) {
            const ar = node.getBoundingClientRect();
            out.push(
              `${node.tagName}.${String(node.className).slice(0, 80)} [${Math.round(ar.width)}x${Math.round(ar.height)} @${Math.round(ar.x)},${Math.round(ar.y)}]`,
            );
            node = node.parentElement;
          }
          return out;
        })(),
        rules: rulesFor(el).slice(0, 12),
      };
    };

    return {
      mq640: matchMedia("(max-width: 640px)").matches,
      list: describe(list),
      card: describe(card),
      cardChildren: pickerCard,
      attach: describe(attach),
      send: describe(send),
      link: describe(link),
      quiet: describe(quiet),
      pickerItem: describe(document.querySelector("li")),
      pickerRoot: describe(document.querySelector(".starter-picker")),
      model: describe(document.querySelector(".model-picker__trigger")),
      local: describe(document.querySelector(".composer__status")),
      skip: describe(document.querySelector(".skip-link")),
      textProbe: (() => {
        const probe = (sel: string) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (!el) return null;
          const range = document.createRange();
          range.selectNodeContents(el);
          const r = range.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            sel,
            innerText: el.innerText,
            textContent: el.textContent?.trim().slice(0, 80),
            childNodes: el.childNodes.length,
            firstChild: el.firstChild?.nodeType + ":" + (el.firstChild?.textContent ?? "").slice(0, 40),
            range: [Math.round(r.width), Math.round(r.height)],
            whiteSpace: cs.whiteSpace,
            letterSpacing: cs.letterSpacing,
            wordSpacing: cs.wordSpacing,
            color: cs.color,
            opacity: cs.opacity,
            clipPath: cs.clipPath,
            mask: cs.mask,
            transform: cs.transform,
            textIndent: cs.textIndent,
          };
        };
        const title = document.querySelector<HTMLElement>(".starter-picker__title");
        const card = document.querySelector<HTMLElement>(".starter-picker__card");
        const chain: string[] = [];
        let node: Element | null = card;
        while (node && chain.length < 8) {
          const cs = getComputedStyle(node);
          chain.push(
            `${node.tagName}.${String(node.className).slice(0, 50)} cv=${cs.contentVisibility} contain=${cs.contain} vis=${cs.visibility} display=${cs.display} h=${cs.height} lh=${cs.lineHeight} fs=${cs.fontSize}`,
          );
          node = node.parentElement;
        }
        return {
          probes: [probe(".quiet-action"), probe(".composer__starter--link"), probe(".starter-picker__card")],
          chains: [".quiet-action", ".composer__starter--link"].map((sel) => {
            const el = document.querySelector<HTMLElement>(sel);
            const out: string[] = [];
            let node: Element | null = el;
            while (node && out.length < 8) {
              const cs = getComputedStyle(node);
              out.push(
                `${node.tagName}.${String(node.className).slice(0, 50)} contain=${cs.contain} cv=${cs.contentVisibility} zoom=${cs.zoom} transform=${cs.transform} overflow=${cs.overflow} w=${cs.width} h=${cs.height}`,
              );
              node = node.parentElement;
            }
            return out;
          }),
          title: title
            ? {
                display: getComputedStyle(title).display,
                position: getComputedStyle(title).position,
                height: getComputedStyle(title).height,
                lineHeight: getComputedStyle(title).lineHeight,
                fontSize: getComputedStyle(title).fontSize,
                visibility: getComputedStyle(title).visibility,
                contentVisibility: getComputedStyle(title).contentVisibility,
                contain: getComputedStyle(title).contain,
                rect: title.getBoundingClientRect().toJSON(),
                clientRects: title.getClientRects().length,
                checkVisibility: title.checkVisibility(),
              }
            : null,
          chain,
          experiment: (() => {
            const measure = (el: HTMLElement) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              const r = range.getBoundingClientRect();
              return {
                rect: [Math.round(r.width), Math.round(r.height)],
                box: [
                  Math.round(el.getBoundingClientRect().width),
                  Math.round(el.getBoundingClientRect().height),
                ],
              };
            };
            const quiet = document.querySelector<HTMLElement>(".quiet-action")!;
            const link = document.querySelector<HTMLElement>(".composer__starter--link")!;
            const card = document.querySelector<HTMLElement>(".starter-picker__card")!;
            const before = {
              quiet: measure(quiet),
              link: measure(link),
              card: measure(card),
            };
            quiet.style.fontSize = "20px";
            quiet.style.width = "auto";
            quiet.style.minWidth = "44px";
            link.style.width = "auto";
            link.style.minWidth = "44px";
            link.style.gap = "0px";
            card.style.height = "auto";
            document.querySelector(".starter-picker__list")!.setAttribute(
              "style",
              "grid-template-rows:auto;grid-template-columns:minmax(0,1fr)",
            );
            return {
              before,
              after: {
                quiet: measure(quiet),
                link: measure(link),
                card: measure(card),
              },
              wrap: (() => {
                const wrapText = (el: HTMLElement) => {
                  const nodes = Array.from(el.childNodes);
                  const text = nodes.find(
                    (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").length > 0,
                  ) as Text | undefined;
                  if (!text) return null;
                  const span = document.createElement("span");
                  span.textContent = text.textContent;
                  el.replaceChild(span, text);
                  const r = span.getBoundingClientRect();
                  const textRange = document.createRange();
                  textRange.selectNodeContents(span);
                  const tr = textRange.getBoundingClientRect();
                  const scs = getComputedStyle(span);
                  const before = {
                    span: [Math.round(r.width), Math.round(r.height)],
                    textRange: [Math.round(tr.width), Math.round(tr.height)],
                    spanFont: scs.fontSize,
                    spanDisplay: scs.display,
                    spanHeight: scs.height,
                    spanLineHeight: scs.lineHeight,
                    spanFlex: scs.flex,
                    spanOverflow: scs.overflow,
                    spanContentVisibility: scs.contentVisibility,
                    spanContain: scs.contain,
                    spanPosition: scs.position,
                    parentDisplay: getComputedStyle(el).display,
                    parentFlexDirection: getComputedStyle(el).flexDirection,
                    parentAlignItems: getComputedStyle(el).alignItems,
                    parentHeight: getComputedStyle(el).height,
                    parentFontSize: getComputedStyle(el).fontSize,
                    parentLineHeight: getComputedStyle(el).lineHeight,
                    innerText: el.innerText,
                  };
                  span.style.display = "inline-block";
                  span.style.height = "auto";
                  span.style.minHeight = "1em";
                  span.style.lineHeight = "1";
                  span.style.overflow = "visible";
                  span.style.contain = "none";
                  span.style.contentVisibility = "visible";
                  const after = (() => {
                    const r2 = span.getBoundingClientRect();
                    const tr2 = document.createRange();
                    tr2.selectNodeContents(span);
                    const t2 = tr2.getBoundingClientRect();
                    return {
                      span: [Math.round(r2.width), Math.round(r2.height)],
                      textRange: [Math.round(t2.width), Math.round(t2.height)],
                      innerText: el.innerText,
                    };
                  })();
                  return { before, after };
                };
                return {
                  quiet: wrapText(quiet),
                  link: wrapText(link),
                  skip: wrapText(document.querySelector<HTMLElement>(".skip-link")!),
                };
              })(),
            };
          })(),
        };
      })(),
      allSmall: Array.from(
        document.querySelectorAll<HTMLElement>(
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"]',
        ),
      )
        .filter((el) => {
          if (el.closest(".sr-only, [aria-hidden='true'], [hidden]")) return false;
          if ((el as HTMLButtonElement).disabled) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44);
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            label:
              el.getAttribute("aria-label") ||
              el.textContent?.trim().slice(0, 40) ||
              el.tagName,
            cls: el.className,
            rect: [Math.round(r.width), Math.round(r.height)],
            html: el.outerHTML.slice(0, 200),
          };
        }),
    };
  });
  console.log(JSON.stringify(info, null, 2));
  await page.screenshot({ path: "/tmp/kilo2-run.Zpomin/debug.png", fullPage: false });
});