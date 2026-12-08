import { Workbench } from "./workbench/application.js";

const root = document.querySelector("main");
try {
  await new Workbench(root).mount();
} catch (error) {
  root.setAttribute("role", "alert");
  root.textContent = "Could not open the workbench. " + error.message;
}
