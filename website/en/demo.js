const el = id => document.getElementById(id);
const revised = "60% of pilot stores reported shorter waits.";
const evidence = [...document.querySelectorAll(".source span")].map(line => line.textContent).join(" ");

el("reset").onclick = () => location.reload();
el("show").onclick = () => {
  el("waiting").hidden = true;
  el("source").hidden = false;
  el("show").textContent = "[1] View highlighted lines →";
  el("stage").focus({ preventScroll: true });
  el("stage").scrollIntoView({ block: "nearest" });
};
el("wrong").onclick = () => {
  el("hint").textContent = "Line 10 tells us what was measured. Does the percentage describe stores or minutes?";
  el("hint").scrollIntoView({ block: "nearest" });
};
el("right").onclick = () => {
  el("choices").hidden = true;
  el("confirmed").hidden = false;
  el("claim").classList.add("corrected");
  el("claim").textContent = "“" + revised + "”";
  el("answer").hidden = false;
  el("save").focus({ preventScroll: true });
  el("claim").scrollIntoView({ block: "nearest" });
};
el("save").onclick = () => {
  const report = [
    "# Pilot report", revised + " [1]", "## Source",
    "[1] field-notes.md, lines 8–10 (fictional example)", "> " + evidence,
  ].join("\n\n") + "\n";
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([report], { type: "text/markdown;charset=utf-8" }));
  link.href = url;
  link.download = "pilot-report.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  el("message").textContent = "Download requested · pilot-report.md";
};
