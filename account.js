const state = {
  user: null,
  orders: []
};

const els = {
  authScreen: document.querySelector("#authScreen"),
  profileScreen: document.querySelector("#profileScreen"),
  loginForm: document.querySelector("#loginForm"),
  registerForm: document.querySelector("#registerForm"),
  authMessage: document.querySelector("#authMessage"),
  logoutButton: document.querySelector("#logoutButton"),
  modeTabs: document.querySelector(".mode-tabs"),
  profileTitle: document.querySelector("#profileTitle"),
  profileForm: document.querySelector("#profileForm"),
  profileMessage: document.querySelector("#profileMessage"),
  accountOrders: document.querySelector("#accountOrders"),
  refreshProfile: document.querySelector("#refreshProfile"),
  adminAreaLink: document.querySelector("#adminAreaLink")
};

const formatMoney = (value) =>
  new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(value / 100);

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

function setMode(mode) {
  els.loginForm.hidden = mode !== "login";
  els.registerForm.hidden = mode !== "register";
  for (const button of els.modeTabs.querySelectorAll("button")) {
    button.classList.toggle("active", button.dataset.mode === mode);
  }
  els.authMessage.textContent = "";
}

function showAuth(message = "") {
  state.user = null;
  state.orders = [];
  setMode("login");
  els.authScreen.hidden = false;
  els.profileScreen.hidden = true;
  els.logoutButton.hidden = true;
  els.authMessage.textContent = message;
}

function showProfile(user, orders = []) {
  state.user = user;
  state.orders = orders;
  els.authScreen.hidden = true;
  els.profileScreen.hidden = false;
  els.logoutButton.hidden = false;
  els.profileTitle.textContent = user.type === "admin" ? `Здравствуйте, ${user.displayName}` : `Здравствуйте, ${user.displayName}`;
  els.adminAreaLink.hidden = user.type !== "admin";
  els.profileForm.hidden = user.type !== "customer";
  renderProfileForm(user);
  renderOrders(orders);
}

function renderProfileForm(user) {
  if (user.type !== "customer") return;
  els.profileForm.displayName.value = user.displayName || "";
  els.profileForm.email.value = user.email || "";
  els.profileForm.phone.value = user.phone || "";
  els.profileForm.address.value = user.address || "";
  els.profileForm.password.value = "";
}

function renderOrders(orders) {
  if (state.user?.type === "admin") {
    els.accountOrders.innerHTML = `<p class="muted">Для управления заказами откройте административную панель.</p>`;
    return;
  }
  els.accountOrders.innerHTML = orders.length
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
              <p class="muted">Статус: ${order.status}</p>
              <ul>${order.items.map((item) => `<li>${item.name} × ${item.quantity}</li>`).join("")}</ul>
            </article>
          `
        )
        .join("")
    : `<p class="muted">Заказов пока нет.</p>`;
}

async function loadProfile() {
  try {
    const data = await api("/api/account/profile");
    showProfile(data.user, data.orders);
  } catch {
    showAuth();
  }
}

async function submitLogin(event) {
  event.preventDefault();
  const formData = new FormData(els.loginForm);
  try {
    await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        identifier: formData.get("identifier"),
        password: formData.get("password")
      })
    });
    els.loginForm.reset();
    await loadProfile();
  } catch (error) {
    els.authMessage.textContent = error.message;
  }
}

async function submitRegister(event) {
  event.preventDefault();
  const formData = new FormData(els.registerForm);
  const payload = Object.fromEntries(formData.entries());
  try {
    await api("/api/auth/register", { method: "POST", body: JSON.stringify(payload) });
    els.registerForm.reset();
    await loadProfile();
  } catch (error) {
    els.authMessage.textContent = error.message;
  }
}

async function updateProfile(event) {
  event.preventDefault();
  const formData = new FormData(els.profileForm);
  const payload = Object.fromEntries(formData.entries());
  if (!payload.password) delete payload.password;
  try {
    const data = await api("/api/account/profile", { method: "PATCH", body: JSON.stringify(payload) });
    els.profileMessage.textContent = "Профиль сохранен.";
    await loadProfile();
    state.user = data.user;
  } catch (error) {
    els.profileMessage.textContent = error.message;
  }
}

async function logout() {
  await api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
  showAuth("Вы вышли из аккаунта.");
}

els.modeTabs.addEventListener("click", (event) => {
  const button = event.target.closest("[data-mode]");
  if (button) setMode(button.dataset.mode);
});

els.loginForm.addEventListener("submit", submitLogin);
els.registerForm.addEventListener("submit", submitRegister);
els.profileForm.addEventListener("submit", updateProfile);
els.logoutButton.addEventListener("click", logout);
els.refreshProfile.addEventListener("click", loadProfile);

loadProfile();
