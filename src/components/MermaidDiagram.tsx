import { useEffect, useRef, useState } from "react";

let mermaidInitialized = false;
let renderSeq = 0;

export function MermaidDiagram({ code }: { code: string }) {
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const codeRef = useRef(code);
  codeRef.current = code;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const mod = await import("mermaid");
          const mermaid = mod.default ?? mod;
          if (!mermaidInitialized) {
            mermaid.initialize({
              startOnLoad: false,
              securityLevel: "strict",
              theme: document.documentElement.dataset.spaceMode === "dark" ? "dark" : "default",
              themeVariables: { fontFamily: "inherit" },
            });
            mermaidInitialized = true;
          }
          const source = codeRef.current.trim();
          if (!source) {
            if (!cancelled) {
              setSvg("");
              setError("");
              setLoading(false);
            }
            return;
          }
          renderSeq += 1;
          const id = `tome-mermaid-${renderSeq}`;
          const result = await mermaid.render(id, source);
          if (!cancelled) {
            setSvg(result.svg);
            setError("");
            setLoading(false);
          }
        } catch (err) {
          // Mermaid may leave a temporary element behind on parse errors.
          document.querySelectorAll('[id^="dtome-mermaid-"]').forEach((node) => node.remove());
          if (!cancelled) {
            setSvg("");
            setError(err instanceof Error ? err.message : String(err));
            setLoading(false);
          }
        }
      })();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code]);

  if (loading && !svg) {
    return <div className="mermaid-placeholder">正在渲染 Mermaid 图表…</div>;
  }
  if (error) {
    return (
      <div className="mermaid-error" role="alert">
        <div className="mermaid-error-title">Mermaid 语法错误</div>
        <div className="mermaid-error-message">{error.split("\n")[0]}</div>
      </div>
    );
  }
  if (!svg) {
    return <div className="mermaid-placeholder">输入 Mermaid 代码后点击「完成」预览图表</div>;
  }
  return (
    <div
      className="mermaid-diagram"
      contentEditable={false}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
