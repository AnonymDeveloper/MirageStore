const state = {
  products: [],
  catalog: [],
  categories: [],
  cart: JSON.parse(localStorage.getItem("sales-suite-cart") || "{}"),
  category: "all",
  search: ""
};

const els = {
  productGrid: document.querySelector("#productGrid"),
  categoryTabs: document.querySelector("#categoryTabs"),
  searchInput: document.querySelector("#searchInput"),
  cartCount: document.querySelector("#cartCount"),
  cartOpen: document.querySelector("#cartOpen"),
  cartClose: document.querySelector("#cartClose"),
  cartDrawer: document.querySelector("#cartDrawer"),
  cartItems: document.querySelector("#cartItems"),
  cartTotal: document.querySelector("#cartTotal"),
  accountLink: document.querySelector(".account-link")
};

const formatMoney = (value) =>
  new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(value / 100);

function saveCart() {
  localStorage.setItem("sales-suite-cart", JSON.stringify(state.cart));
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

async function loadStaticStore() {
  const response = await fetch("./data/store.json");
  if (!response.ok) throw new Error("Static catalog is unavailable");
  return response.json();
}

async function loadProductData(params) {
  try {
    const [visible, catalog] = await Promise.all([
      api(`/api/products?${params}`),
      api("/api/products?category=all&search=")
    ]);
    return { visible, catalog };
  } catch {
    const store = await loadStaticStore();
    const category = params.get("category") || "all";
    const search = (params.get("search") || "").toLowerCase();
    const products = store.products || [];
    const filtered = products
      .filter((product) => category === "all" || product.category === category)
      .filter((product) => {
        const haystack = `${product.name} ${product.category} ${product.description}`.toLowerCase();
        return !search || haystack.includes(search);
      });
    const categories = [...new Set(products.map((product) => product.category))].sort();
    return {
      visible: { products: filtered, categories },
      catalog: { products, categories }
    };
  }
}

async function loadAccountState() {
  if (!els.accountLink) return;
  try {
    const data = await api("/api/auth/me");
    els.accountLink.textContent = data.user?.type === "admin" ? "Рабочий аккаунт" : "Мой аккаунт";
  } catch {
    els.accountLink.textContent = "Войти в аккаунт";
  }
}

async function loadProducts() {
  const params = new URLSearchParams({ category: state.category, search: state.search });
  const { visible, catalog } = await loadProductData(params);
  state.products = visible.products;
  state.catalog = catalog.products;
  state.categories = visible.categories;
  renderCategories();
  renderProducts();
  renderCart();
}

function renderCategories() {
  const categories = ["all", ...state.categories];
  els.categoryTabs.innerHTML = categories
    .map((category) => {
      const label = category === "all" ? "Все" : category;
      return `<button type="button" class="${category === state.category ? "active" : ""}" data-category="${category}">${label}</button>`;
    })
    .join("");
}

function renderProducts() {
  if (state.products.length === 0) {
    els.productGrid.innerHTML = `<p class="muted">Товары не найдены.</p>`;
    return;
  }
  els.productGrid.innerHTML = state.products
    .map(
      (product) => `
        <article class="product-card">
          <img src="${product.image}" alt="${product.name}" loading="lazy">
          <div class="product-body">
            <div class="product-meta">
              <span class="badge">${product.category}</span>
              ${product.featured ? `<span class="stock">Хит</span>` : ""}
            </div>
            <h3>${product.name}</h3>
            <p>${product.description}</p>
            <div class="product-meta">
              <span class="price">${formatMoney(product.price)}</span>
              <span class="stock">${product.stock} шт.</span>
            </div>
            <button class="primary-button" type="button" data-add="${product.id}" ${product.stock < 1 ? "disabled" : ""}>
              ${product.stock < 1 ? "Нет в наличии" : "В корзину"}
            </button>
          </div>
        </article>
      `
    )
    .join("");
}

function cartEntries() {
  return Object.entries(state.cart)
    .map(([id, quantity]) => {
      const product = state.catalog.find((item) => item.id === id);
      return product ? { ...product, quantity } : null;
    })
    .filter(Boolean);
}

function cartTotal() {
  return cartEntries().reduce((sum, item) => sum + item.price * item.quantity, 0);
}

function renderCart() {
  const entries = cartEntries();
  const count = entries.reduce((sum, item) => sum + item.quantity, 0);
  els.cartCount.textContent = count;
  els.cartTotal.textContent = formatMoney(cartTotal());
  els.cartItems.innerHTML = entries.length
    ? entries
        .map(
          (item) => `
            <div class="cart-line">
              <div>
                <strong>${item.name}</strong>
                <div class="muted">${formatMoney(item.price)} × ${item.quantity}</div>
              </div>
              <div class="qty-tools">
                <button type="button" data-dec="${item.id}" aria-label="Уменьшить">−</button>
                <strong>${item.quantity}</strong>
                <button type="button" data-inc="${item.id}" aria-label="Увеличить">+</button>
              </div>
            </div>
          `
        )
        .join("")
    : `<p class="muted">Корзина пока пустая.</p>`;
}

function addToCart(id) {
  const product = state.products.find((item) => item.id === id);
  if (!product) return;
  const current = state.cart[id] || 0;
  if (current >= product.stock) return;
  state.cart[id] = current + 1;
  saveCart();
  renderCart();
}

function changeCart(id, delta) {
  const product = state.catalog.find((item) => item.id === id);
  const next = (state.cart[id] || 0) + delta;
  if (!product || next <= 0) {
    delete state.cart[id];
  } else {
    state.cart[id] = Math.min(next, product.stock);
  }
  saveCart();
  renderCart();
}

els.categoryTabs.addEventListener("click", (event) => {
  const button = event.target.closest("[data-category]");
  if (!button) return;
  state.category = button.dataset.category;
  loadProducts();
});

els.searchInput.addEventListener("input", (event) => {
  state.search = event.target.value.trim();
  loadProducts();
});

els.productGrid.addEventListener("click", (event) => {
  const button = event.target.closest("[data-add]");
  if (button) addToCart(button.dataset.add);
});

els.cartItems.addEventListener("click", (event) => {
  const inc = event.target.closest("[data-inc]");
  const dec = event.target.closest("[data-dec]");
  if (inc) changeCart(inc.dataset.inc, 1);
  if (dec) changeCart(dec.dataset.dec, -1);
});

els.cartOpen.addEventListener("click", () => {
  els.cartDrawer.classList.add("open");
  els.cartDrawer.setAttribute("aria-hidden", "false");
});

els.cartClose.addEventListener("click", () => {
  els.cartDrawer.classList.remove("open");
  els.cartDrawer.setAttribute("aria-hidden", "true");
});

loadProducts();
loadAccountState();
