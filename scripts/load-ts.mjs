// Загружает модули приложения прямо из src/ для проверочных скриптов: `await loadTs("src/lib/…")`.
// Импорты находятся так же, как в сборке: «@/…», без расширения, папка с index, .json. Поэтому
// новый импорт в модуле не ломает скрипт — раньше каждый скрипт копировал файлы во временную
// папку и правил импорты заменой строк.
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const src = new URL("src/", root);
const isFile = (url) => existsSync(url) && statSync(url).isFile();
const inSrc = (url) => url?.startsWith(src.href);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
    const alias = specifier.startsWith("@/");
    if (alias || (inSrc(context.parentURL) && /^\.{1,2}\//.test(specifier))) {
      const base = alias ? new URL(specifier.slice(2), src).href : new URL(specifier, context.parentURL).href;
      for (const tail of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"])
        if (isFile(new URL(base + tail))) return { url: base + tail, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!inSrc(url)) return next(url, context);
    const path = fileURLToPath(url);
    if (path.endsWith(".json"))
      return { format: "module", source: `export default ${readFileSync(path, "utf8")}`, shortCircuit: true };
    if (!/\.tsx?$/.test(path)) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
      fileName: path,
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

/** Путь — от корня репозитория. */
export const loadTs = (path) => import(new URL(path, root).href);
