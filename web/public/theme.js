// Light by default; dark only when the visitor picked it. "js" lets CSS stage entrances safely.
document.documentElement.classList.add("js");
try { if (localStorage.getItem("theme") === "dark") document.documentElement.dataset.theme = "dark"; } catch (e) {}
