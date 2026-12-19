async function api(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function fill(select, items, value, label, placeholder) {
  select.innerHTML = `<option value="">${placeholder}</option>` +
    items.map((i) => `<option value="${i[value]}">${i[label]}</option>`).join("");
  select.disabled = items.length === 0;
}

function reset(select, placeholder) {
  select.innerHTML = `<option value="">${placeholder}</option>`;
  select.disabled = true;
}

function show(el, text, type) {
  el.className = "msg " + type;
  el.textContent = text;
  el.hidden = false;
}

function resultTable(rows, totalLabel) {
  const total = rows.reduce((s, r) => s + r.score, 0);
  return `<table>
    <tr><th>Party</th><th class="n">Score</th></tr>
    ${rows.map((r) => `<tr><td>${r.party}</td><td class="n">${r.score.toLocaleString()}</td></tr>`).join("")}
    <tr class="total"><td>${totalLabel}</td><td class="n">${total.toLocaleString()}</td></tr>
  </table>`;
}

function pageHeader(active) {
  const links = [["q1.html", "Polling unit"], ["q2.html", "LGA total"], ["q3.html", "New result"]];
  document.querySelector("header").innerHTML = `<div class="in">
    <a class="brand" href="/">Delta State Results</a>
    <nav>${links.map(([h, t]) => `<a href="${h}"${h === active ? ' class="on"' : ""}>${t}</a>`).join("")}</nav>
  </div>`;
}
