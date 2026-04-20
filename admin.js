const state = {
  user: null,
  products: [],
  orders: [],
  users: []
};

const els = {
  loginScreen: document.querySelector("#loginScreen"),
  adminPanel: document.querySelector("#adminPanel"),
  loginForm: document.querySelector("#loginForm"),
  loginMessage: document.querySelector("#loginMessage"),
  logoutButton: document.querySelector("#logoutButton"),
  adminMetrics: document.querySelector("#adminMetrics"),
  ordersList: document.querySelector("#ordersList"),
  refreshAdmin: document.querySelector("#refreshAdmin"),
  refreshOrders: document.querySelector("#refreshOrders"),
  refreshProducts: document.querySelector("#refreshProducts"),
  productForm: document.querySelector("#productForm"),
  productMessage: document.querySelector("#productMessage"),
  adminProducts: document.querySelector("#adminProducts"),
  productsPanel: document.querySelector("#productsPanel"),
  usersPanel: document.querySelector("#usersPanel"),
  refreshUsers: document.querySelector("#refreshUsers"),
  userForm: document.querySelector("#userForm"),
  userMessage: document.querySelector("#userMessage"),
  usersList: document.querySelector("#usersList")
};

const roleLabels = {
  owner: "Владелец",
  manager: "Менеджер",
  operator: "Оператор"
};

const formatMoney = (value) =>
  new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(value / 100);

function canManageProducts() {
  return ["owner", "manager"].includes(state.user?.role);
}

function canManageUsers() {
  return state.user?.role === "owner";
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(data.error || "Ошибка запроса");
  return data;
}

function showAdmin(user) {
  state.user = user;
  els.loginScreen.hidden = true;
  els.adminPanel.hidden = false;
  els.logoutButton.hidden = false;
  els.productsPanel.hidden = !canManageProducts();
  els.productForm.hidden = !canManageProducts();
  els.usersPanel.hidden = !canManageUsers();
}

function showLogin(message = "") {
  state.user = null;
  els.loginScreen.hidden = false;
  els.adminPanel.hidden = true;
  els.logoutButton.hidden = true;
  els.loginMessage.textContent = message;
}

async function checkSession() {
  try {
    const data = await api("/api/admin/me");
    showAdmin(data.user);
    await loadAdmin();
  } catch {
    showLogin();
  }
}

async function submitLogin(event) {
  event.preventDefault();
  const formData = new FormData(els.loginForm);
  try {
    const data = await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        username: formData.get("username"),
        password: formData.get("password")
      })
    });
    els.loginForm.reset();
    showAdmin(data.user);
    await loadAdmin();
  } catch (error) {
    showLogin(error.message);
  }
}

async function logout() {
  await api("/api/admin/logout", { method: "POST", body: "{}" }).catch(() => {});
  showLogin("Вы вышли из админ-панели.");
}

async function loadAdmin() {
  try {
    const requests = [api("/api/admin/summary"), api("/api/admin/orders")];
    if (canManageProducts()) requests.push(api("/api/products?category=all&search="));
    if (canManageUsers()) requests.push(api("/api/admin/users"));
    const [summary, orders, products, users] = await Promise.all(requests);
    state.orders = orders.orders;
    state.products = products?.products || [];
    state.users = users?.users || [];
    renderMetrics(summary);
    renderOrders(state.orders);
    renderProducts();
    renderUsers();
  } catch (error) {
    showLogin(error.message);
  }
}

function renderMetrics(summary) {
  const metrics = [
    ["Выручка", formatMoney(summary.revenue)],
    ["Заказы", summary.orderCount],
    ["Открытые", summary.openOrders],
    ["Мало остатков", summary.lowStock],
    ["Роль", roleLabels[state.user.role] || state.user.role]
  ];
  els.adminMetrics.innerHTML = metrics
    .map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
}

function renderOrders(orders) {
  els.ordersList.innerHTML = orders.length
    ? orders
        .map(
          (order) => `
            <article class="order-card">
              <header>
                <div>
                  <strong>${order.number}</strong>
                  <div class="muted">${new Date(order.createdAt).toLocaleString("ru-RU")}</div>
                </div>
                <strong>${formatMoney(order.total)}</strong>
              </header>
              <p><strong>${order.customer.name}</strong> · ${order.customer.phone}</p>
              <ul>${order.items.map((item) => `<li>${item.name} × ${item.quantity}</li>`).join("")}</ul>
              <select class="status-select" data-order="${order.id}">
                ${["new", "paid", "packed", "shipped", "completed", "cancelled"]
                  .map((status) => `<option value="${status}" ${status === order.status ? "selected" : ""}>${status}</option>`)
                  .join("")}
              </select>
            </article>
          `
        )
        .join("")
    : `<p class="muted">Заказов пока нет.</p>`;
}

function renderProducts() {
  if (!canManageProducts()) {
    els.adminProducts.innerHTML = "";
    return;
  }
  els.adminProducts.innerHTML = state.products.length
    ? state.products
        .map(
          (product) => `
            <form class="product-edit-card" data-product-form="${product.id}">
              <img src="${product.image}" alt="${product.name}" loading="lazy">
              <div class="product-edit-fields">
                <input name="name" required value="${escapeAttr(product.name)}" placeholder="Название">
                <input name="category" required value="${escapeAttr(product.category)}" placeholder="Категория">
                <input name="price" required type="number" min="0" step="100" value="${product.price}" placeholder="Цена в копейках">
                <input name="stock" required type="number" min="0" step="1" value="${product.stock}" placeholder="Остаток">
                <input name="image" required value="${escapeAttr(product.image)}" placeholder="URL изображения">
                <textarea name="description" required placeholder="Описание">${escapeHtml(product.description)}</textarea>
                <label class="checkbox-line"><input name="featured" type="checkbox" ${product.featured ? "checked" : ""}> Популярный товар</label>
                <div class="button-row">
                  <button class="primary-button" type="submit">Сохранить</button>
                  <button class="secondary-button danger-button" type="button" data-delete-product="${product.id}">Удалить</button>
                </div>
              </div>
            </form>
          `
        )
        .join("")
    : `<p class="muted">Товаров пока нет.</p>`;
}

function renderUsers() {
  if (!canManageUsers()) {
    els.usersList.innerHTML = "";
    return;
  }
  els.usersList.innerHTML = state.users
    .map(
      (user) => `
        <form class="user-card" data-user-form="${user.id}">
          <div>
            <strong>${escapeHtml(user.displayName)}</strong>
            <div class="muted">${escapeHtml(user.username)}</div>
          </div>
          <input name="displayName" required value="${escapeAttr(user.displayName)}" placeholder="Имя">
          <select name="role">
            ${Object.entries(roleLabels)
              .map(([role, label]) => `<option value="${role}" ${role === user.role ? "selected" : ""}>${label}</option>`)
              .join("")}
          </select>
          <input name="password" type="password" minlength="6" placeholder="Новый пароль">
          <label class="checkbox-line"><input name="active" type="checkbox" ${user.active ? "checked" : ""}> Активен</label>
          <div class="button-row">
            <button class="primary-button" type="submit">Сохранить</button>
            <button class="secondary-button danger-button" type="button" data-delete-user="${user.id}">Удалить</button>
          </div>
        </form>
      `
    )
    .join("");
}

function productPayload(form) {
  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  payload.featured = formData.has("featured");
  payload.price = Number(payload.price);
  payload.stock = Number(payload.stock);
  return payload;
}

async function submitProduct(event) {
  event.preventDefault();
  try {
    await api("/api/admin/products", { method: "POST", body: JSON.stringify(productPayload(els.productForm)) });
    els.productMessage.textContent = "Товар добавлен.";
    els.productForm.reset();
    await loadAdmin();
  } catch (error) {
    els.productMessage.textContent = error.message;
  }
}

async function submitProductEdit(form) {
  await api(`/api/admin/products/${form.dataset.productForm}`, {
    method: "PATCH",
    body: JSON.stringify(productPayload(form))
  });
  await loadAdmin();
}

async function deleteProduct(id) {
  await api(`/api/admin/products/${id}`, { method: "DELETE" });
  await loadAdmin();
}

async function submitUser(event) {
  event.preventDefault();
  const formData = new FormData(els.userForm);
  const payload = Object.fromEntries(formData.entries());
  try {
    await api("/api/admin/users", { method: "POST", body: JSON.stringify(payload) });
    els.userMessage.textContent = "Сотрудник добавлен.";
    els.userForm.reset();
    await loadAdmin();
  } catch (error) {
    els.userMessage.textContent = error.message;
  }
}

async function submitUserEdit(form) {
  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  payload.active = formData.has("active");
  if (!payload.password) delete payload.password;
  await api(`/api/admin/users/${form.dataset.userForm}`, {
    method: "PATCH",
    body: JSON.stringify(payload)
  });
  await loadAdmin();
}

async function deleteUser(id) {
  await api(`/api/admin/users/${id}`, { method: "DELETE" });
  await loadAdmin();
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}

els.loginForm.addEventListener("submit", submitLogin);
els.logoutButton.addEventListener("click", logout);
els.refreshAdmin.addEventListener("click", loadAdmin);
els.refreshOrders.addEventListener("click", loadAdmin);
els.refreshProducts.addEventListener("click", loadAdmin);
els.refreshUsers.addEventListener("click", loadAdmin);
els.productForm.addEventListener("submit", submitProduct);
els.userForm.addEventListener("submit", submitUser);

els.ordersList.addEventListener("change", async (event) => {
  const select = event.target.closest("[data-order]");
  if (!select) return;
  try {
    await api(`/api/admin/orders/${select.dataset.order}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: select.value })
    });
    await loadAdmin();
  } catch (error) {
    alert(error.message);
  }
});

els.adminProducts.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await submitProductEdit(event.target);
  } catch (error) {
    alert(error.message);
  }
});

els.adminProducts.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-product]");
  if (!button) return;
  try {
    await deleteProduct(button.dataset.deleteProduct);
  } catch (error) {
    alert(error.message);
  }
});

els.usersList.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await submitUserEdit(event.target);
  } catch (error) {
    alert(error.message);
  }
});

els.usersList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-user]");
  if (!button) return;
  try {
    await deleteUser(button.dataset.deleteUser);
  } catch (error) {
    alert(error.message);
  }
});

checkSession();
