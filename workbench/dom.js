export function element(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(options)) {
    if (value === null || value === undefined) {
      continue;
    }
    if (key === "className") {
      node.className = value;
    } else if (key === "text") {
      node.textContent = value;
    } else if (key === "data") {
      Object.assign(node.dataset, value);
    } else if (key === "onClick") {
      node.addEventListener("click", value);
    } else if (key === "checked" || key === "disabled" || key === "hidden") {
      node[key] = Boolean(value);
    } else if (key === "value" && (tag === "input" || tag === "select" || tag === "textarea")) {
      node.value = value;
    } else {
      node.setAttribute(key, String(value));
    }
  }
  node.append(...children);
  return node;
}

export function button(text, action, options = {}) {
  return element("button", { type: "button", text, onClick: action, ...options });
}

export function section(title, ...children) {
  return element("section", { className: "panel" },
    element("h2", { text: title }),
    ...children
  );
}

export function definition(items) {
  const list = element("dl", { className: "measurements" });
  for (const [label, value] of items) {
    list.append(
      element("dt", { text: label }),
      element("dd", { text: value ?? "Unavailable" })
    );
  }
  return list;
}

export function dataTable(headings, rows, caption) {
  const table = element("table");
  const titles = element("tr");
  for (const title of headings) {
    titles.append(element("th", { scope: "col", text: title }));
  }
  const header = element("thead", {}, titles);
  const body = element("tbody");
  for (const row of rows) {
    const line = element("tr");
    for (const value of row) {
      const cell = element("td");
      if (value instanceof Node) {
        cell.append(value);
      } else {
        cell.textContent = value ?? "—";
      }
      line.append(cell);
    }
    body.append(line);
  }
  if (caption) {
    table.append(element("caption", { text: caption }));
  }
  table.append(header, body);
  return element("div", { className: "table-scroll" }, table);
}

export function ms(value) {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  }) + " ms";
}

export function atTime(epoch) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium"
  }).format(new Date(epoch));
}

export function downloadJson(name, value) {
  const text = JSON.stringify(value, null, 2);
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const anchor = element("a", { href: url, download: name });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function optionsFor(select, values, selected) {
  select.replaceChildren(...values.map(([value, label]) => {
    const option = element("option", { value, text: label });
    option.selected = value === selected;
    return option;
  }));
}

export function announce(node, text, error = false) {
  node.classList.toggle("problem", error);
  node.textContent = text;
}

export function labelControl(text, control) {
  return element("label", { className: "field" },
    element("span", { text }),
    control
  );
}
