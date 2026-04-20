const http = require("http");
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
const SESSION_COOKIE = "sales_suite_session";
const ADMIN_ROLES = new Set(["owner", "manager", "operator"]);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_FILE = path.join(ROOT, "data", "store.json");
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

let writeQueue = Promise.resolve();
const sessions = new Map();

function send(res, status, body, headers = JSON_HEADERS) {
  res.writeHead(status, headers);
  if (Buffer.isBuffer(body) || typeof body === "string") {
    res.end(body);
    return;
  }
  res.end(JSON.stringify(body));
}

function sendError(res, status, message, details) {
  send(res, status, { error: message, details });
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      })
  );
}

function setSessionCookie(res, token) {
  res.setHeader(
    "set-cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`
  );
}

function clearSessionCookie(res) {
  res.setHeader("set-cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 100000, 32, "sha256").toString("hex");
  return { salt, hash };
}

function verifyPassword(password, user) {
  if (!user || !user.passwordHash || !user.passwordSalt) return false;
  const candidate = hashPassword(password, user.passwordSalt).hash;
  const expected = Buffer.from(user.passwordHash, "hex");
  const actual = Buffer.from(candidate, "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function sanitizeAdminUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    active: user.active !== false,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt
  };
}

function sanitizeCustomerUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    phone: user.phone || "",
    address: user.address || "",
    createdAt: user.createdAt,
    updatedAt: user.updatedAt
  };
}

function defaultAdminUser() {
  const password = hashPassword(ADMIN_PASSWORD);
  return {
    id: "usr-owner",
    username: ADMIN_USERNAME,
    displayName: "Owner",
    role: "owner",
    active: true,
    passwordSalt: password.salt,
    passwordHash: password.hash,
    createdAt: new Date().toISOString()
  };
}

function ensureStoreShape(store) {
  if (!Array.isArray(store.products)) store.products = [];
  if (!Array.isArray(store.orders)) store.orders = [];
  if (!Array.isArray(store.customerUsers)) store.customerUsers = [];
  if (!Array.isArray(store.adminUsers) || store.adminUsers.length === 0) {
    store.adminUsers = [defaultAdminUser()];
  }
  return store;
}

async function readStore() {
  const raw = await fs.readFile(DATA_FILE, "utf8");
  return ensureStoreShape(JSON.parse(raw));
}

function writeStore(mutator) {
  writeQueue = writeQueue.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    await fs.writeFile(DATA_FILE, JSON.stringify(store, null, 2) + "\n", "utf8");
    return result;
  });
  return writeQueue;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Invalid JSON body");
    error.statusCode = 400;
    throw error;
  }
}

function moneyToCents(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return Math.round(amount);
}

function publicProduct(product) {
  return {
    id: product.id,
    name: product.name,
    category: product.category,
    price: product.price,
    stock: product.stock,
    featured: Boolean(product.featured),
    description: product.description,
    image: product.image
  };
}

function createSession(res, type, user) {
  const token = crypto.randomBytes(32).toString("hex");
  const session = {
    type,
    userId: user.id,
    displayName: user.displayName,
    expiresAt: Date.now() + 24 * 60 * 60 * 1000
  };
  if (type === "admin") {
    session.username = user.username;
    session.role = user.role;
  } else {
    session.email = user.email;
  }
  sessions.set(token, session);
  setSessionCookie(res, token);
  return session;
}

function getSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  return session;
}

function requireAdmin(req) {
  return Boolean(getAdminSession(req));
}

function getAdminSession(req) {
  const session = getSession(req);
  return session?.type === "admin" ? session : null;
}

function requireRole(req, res, roles) {
  const session = getAdminSession(req);
  if (!session) {
    sendError(res, 401, "Admin login is required");
    return null;
  }
  if (!roles.includes(session.role)) {
    sendError(res, 403, "You do not have permission for this action");
    return null;
  }
  return session;
}

function validateRole(role) {
  const cleanRole = String(role || "").trim();
  if (!ADMIN_ROLES.has(cleanRole)) {
    throw Object.assign(new Error("Invalid admin role"), { statusCode: 422 });
  }
  return cleanRole;
}

function validateUserPayload(payload, existing = null) {
  const user = existing ? { ...existing } : {};
  if (payload.username !== undefined || !existing) {
    const username = String(payload.username || "").trim().toLowerCase();
    if (!username) throw Object.assign(new Error("username is required"), { statusCode: 422 });
    user.username = username;
  }
  if (payload.displayName !== undefined || !existing) {
    user.displayName = String(payload.displayName || payload.username || "").trim() || user.username;
  }
  if (payload.role !== undefined || !existing) user.role = validateRole(payload.role || "operator");
  if (payload.active !== undefined) user.active = Boolean(payload.active);
  if (!existing || payload.password) {
    const password = String(payload.password || "");
    if (password.length < 6) {
      throw Object.assign(new Error("password must be at least 6 characters"), { statusCode: 422 });
    }
    const hashed = hashPassword(password);
    user.passwordSalt = hashed.salt;
    user.passwordHash = hashed.hash;
  }
  return user;
}

function validateCustomerPayload(payload, existing = null) {
  const user = existing ? { ...existing } : {};
  if (payload.email !== undefined || !existing) {
    const email = String(payload.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw Object.assign(new Error("Valid email is required"), { statusCode: 422 });
    }
    user.email = email;
  }
  if (payload.displayName !== undefined || !existing) {
    const displayName = String(payload.displayName || "").trim();
    if (!displayName) throw Object.assign(new Error("displayName is required"), { statusCode: 422 });
    user.displayName = displayName;
  }
  if (payload.phone !== undefined) user.phone = String(payload.phone || "").trim();
  if (payload.address !== undefined) user.address = String(payload.address || "").trim();
  if (!existing || payload.password) {
    const password = String(payload.password || "");
    if (password.length < 6) {
      throw Object.assign(new Error("password must be at least 6 characters"), { statusCode: 422 });
    }
    const hashed = hashPassword(password);
    user.passwordSalt = hashed.salt;
    user.passwordHash = hashed.hash;
  }
  return user;
}

function orderNumber() {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  return `SO-${stamp}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function validateProductPayload(payload, existing = {}) {
  const product = { ...existing };
  const fields = ["name", "category", "description", "image"];
  for (const field of fields) {
    if (payload[field] !== undefined) {
      const value = String(payload[field]).trim();
      if (!value) throw Object.assign(new Error(`${field} is required`), { statusCode: 422 });
      product[field] = value;
    }
  }
  if (payload.price !== undefined) {
    const price = moneyToCents(payload.price);
    if (price === null) throw Object.assign(new Error("price must be a positive number"), { statusCode: 422 });
    product.price = price;
  }
  if (payload.stock !== undefined) {
    const stock = Number(payload.stock);
    if (!Number.isInteger(stock) || stock < 0) {
      throw Object.assign(new Error("stock must be a non-negative integer"), { statusCode: 422 });
    }
    product.stock = stock;
  }
  if (payload.featured !== undefined) product.featured = Boolean(payload.featured);
  for (const field of ["name", "category", "price", "stock", "description", "image"]) {
    if (product[field] === undefined || product[field] === "") {
      throw Object.assign(new Error(`${field} is required`), { statusCode: 422 });
    }
  }
  return product;
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") {
    return send(res, 200, { ok: true, service: "sales-suite" });
  }

  if (req.method === "GET" && url.pathname === "/api/products") {
    const store = await readStore();
    const search = (url.searchParams.get("search") || "").toLowerCase();
    const category = url.searchParams.get("category") || "all";
    const products = store.products
      .filter((product) => category === "all" || product.category === category)
      .filter((product) => {
        const haystack = `${product.name} ${product.category} ${product.description}`.toLowerCase();
        return !search || haystack.includes(search);
      })
      .map(publicProduct);
    const categories = [...new Set(store.products.map((product) => product.category))].sort();
    return send(res, 200, { products, categories });
  }

  const productMatch = url.pathname.match(/^\/api\/products\/([^/]+)$/);
  if (req.method === "GET" && productMatch) {
    const store = await readStore();
    const product = store.products.find((item) => item.id === productMatch[1]);
    if (!product) return sendError(res, 404, "Product not found");
    return send(res, 200, { product: publicProduct(product) });
  }

  if (req.method === "POST" && url.pathname === "/api/orders") {
    const payload = await readJson(req);
    const session = getSession(req);
    const result = await writeStore((store) => {
      const items = Array.isArray(payload.items) ? payload.items : [];
      const customer = payload.customer || {};
      const cleanCustomer = {
        name: String(customer.name || "").trim(),
        email: String(customer.email || "").trim(),
        phone: String(customer.phone || "").trim(),
        address: String(customer.address || "").trim()
      };
      if (!cleanCustomer.name || !cleanCustomer.email || !cleanCustomer.phone || !cleanCustomer.address) {
        throw Object.assign(new Error("Customer name, email, phone, and address are required"), { statusCode: 422 });
      }
      if (items.length === 0) {
        throw Object.assign(new Error("Order must include at least one product"), { statusCode: 422 });
      }

      const orderItems = items.map((item) => {
        const product = store.products.find((candidate) => candidate.id === item.id);
        const quantity = Number(item.quantity);
        if (!product) throw Object.assign(new Error(`Product ${item.id} was not found`), { statusCode: 422 });
        if (!Number.isInteger(quantity) || quantity < 1) {
          throw Object.assign(new Error(`Invalid quantity for ${product.name}`), { statusCode: 422 });
        }
        if (product.stock < quantity) {
          throw Object.assign(new Error(`Only ${product.stock} item(s) left for ${product.name}`), { statusCode: 409 });
        }
        return {
          productId: product.id,
          name: product.name,
          price: product.price,
          quantity,
          lineTotal: product.price * quantity
        };
      });

      for (const item of orderItems) {
        const product = store.products.find((candidate) => candidate.id === item.productId);
        product.stock -= item.quantity;
      }

      const subtotal = orderItems.reduce((sum, item) => sum + item.lineTotal, 0);
      const shipping = subtotal >= 15000 ? 0 : 900;
      const total = subtotal + shipping;
      const order = {
        id: crypto.randomUUID(),
        number: orderNumber(),
        status: "new",
        createdAt: new Date().toISOString(),
        customerUserId: session?.type === "customer" ? session.userId : null,
        customer: cleanCustomer,
        items: orderItems,
        subtotal,
        shipping,
        total,
        paymentMethod: String(payload.paymentMethod || "card"),
        note: String(payload.note || "").trim()
      };
      store.orders.unshift(order);
      return { order };
    });
    return send(res, 201, { order: result.order });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/register") {
    const payload = await readJson(req);
    const result = await writeStore((store) => {
      const user = validateCustomerPayload(payload);
      const identifierTaken =
        store.customerUsers.some((item) => item.email === user.email) ||
        store.adminUsers.some((item) => item.username === user.email);
      if (identifierTaken) {
        throw Object.assign(new Error("Account already exists"), { statusCode: 409 });
      }
      user.id = `cus-${crypto.randomBytes(4).toString("hex")}`;
      user.createdAt = new Date().toISOString();
      store.customerUsers.push(user);
      return { user };
    });
    createSession(res, "customer", result.user);
    return send(res, 201, { user: { type: "customer", ...sanitizeCustomerUser(result.user) } });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const payload = await readJson(req);
    const store = await readStore();
    const identifier = String(payload.identifier || payload.email || payload.username || "").trim().toLowerCase();
    const admin = store.adminUsers.find((item) => item.username === identifier && item.active !== false);
    if (admin && verifyPassword(payload.password, admin)) {
      createSession(res, "admin", admin);
      return send(res, 200, { user: { type: "admin", ...sanitizeAdminUser(admin) } });
    }
    const customer = store.customerUsers.find((item) => item.email === identifier);
    if (customer && verifyPassword(payload.password, customer)) {
      createSession(res, "customer", customer);
      return send(res, 200, { user: { type: "customer", ...sanitizeCustomerUser(customer) } });
    }
    return sendError(res, 401, "Invalid login or password");
  }

  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) sessions.delete(token);
    clearSessionCookie(res);
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    const session = getSession(req);
    if (!session) return sendError(res, 401, "Login is required");
    if (session.type === "admin") {
      return send(res, 200, {
        user: {
          type: "admin",
          id: session.userId,
          username: session.username,
          displayName: session.displayName,
          role: session.role
        }
      });
    }
    return send(res, 200, {
      user: {
        type: "customer",
        id: session.userId,
        email: session.email,
        displayName: session.displayName
      }
    });
  }

  if (req.method === "GET" && url.pathname === "/api/account/profile") {
    const session = getSession(req);
    if (!session) return sendError(res, 401, "Login is required");
    if (session.type === "admin") {
      return send(res, 200, {
        user: {
          type: "admin",
          id: session.userId,
          username: session.username,
          displayName: session.displayName,
          role: session.role
        },
        orders: []
      });
    }
    const store = await readStore();
    const user = store.customerUsers.find((item) => item.id === session.userId);
    if (!user) return sendError(res, 404, "Account not found");
    const orders = store.orders.filter((order) => order.customerUserId === user.id || order.customer.email === user.email);
    return send(res, 200, { user: { type: "customer", ...sanitizeCustomerUser(user) }, orders });
  }

  if (req.method === "PATCH" && url.pathname === "/api/account/profile") {
    const session = getSession(req);
    if (!session) return sendError(res, 401, "Login is required");
    if (session.type !== "customer") return sendError(res, 403, "Only customer profiles can be edited here");
    const payload = await readJson(req);
    const result = await writeStore((store) => {
      const index = store.customerUsers.findIndex((item) => item.id === session.userId);
      if (index === -1) throw Object.assign(new Error("Account not found"), { statusCode: 404 });
      const updated = validateCustomerPayload(payload, store.customerUsers[index]);
      if (
        updated.email !== store.customerUsers[index].email &&
        (store.customerUsers.some((item) => item.email === updated.email) ||
          store.adminUsers.some((item) => item.username === updated.email))
      ) {
        throw Object.assign(new Error("Account already exists"), { statusCode: 409 });
      }
      updated.updatedAt = new Date().toISOString();
      store.customerUsers[index] = updated;
      for (const [, activeSession] of sessions) {
        if (activeSession.userId === updated.id && activeSession.type === "customer") {
          activeSession.email = updated.email;
          activeSession.displayName = updated.displayName;
        }
      }
      return { user: updated };
    });
    return send(res, 200, { user: { type: "customer", ...sanitizeCustomerUser(result.user) } });
  }

  if (req.method === "POST" && url.pathname === "/api/admin/login") {
    const payload = await readJson(req);
    const store = await readStore();
    const username = String(payload.username || "").trim().toLowerCase();
    const user = store.adminUsers.find((item) => item.username === username && item.active !== false);
    if (!verifyPassword(payload.password, user)) {
      return sendError(res, 401, "Invalid login or password");
    }
    createSession(res, "admin", user);
    return send(res, 200, { ok: true, user: sanitizeAdminUser(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/admin/logout") {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) sessions.delete(token);
    clearSessionCookie(res);
    return send(res, 200, { ok: true });
  }

  if (url.pathname.startsWith("/api/admin/") && !requireAdmin(req)) {
    return sendError(res, 401, "Admin login is required");
  }

  if (req.method === "GET" && url.pathname === "/api/admin/me") {
    const session = getAdminSession(req);
    return send(res, 200, {
      user: {
        id: session.userId,
        username: session.username,
        displayName: session.displayName,
        role: session.role
      }
    });
  }

  if (req.method === "GET" && url.pathname === "/api/admin/summary") {
    const store = await readStore();
    const revenue = store.orders.reduce((sum, order) => sum + order.total, 0);
    const openOrders = store.orders.filter((order) => !["completed", "cancelled"].includes(order.status)).length;
    const lowStock = store.products.filter((product) => product.stock <= 5).length;
    return send(res, 200, {
      revenue,
      orderCount: store.orders.length,
      openOrders,
      lowStock,
      productCount: store.products.length
    });
  }

  if (req.method === "GET" && url.pathname === "/api/admin/orders") {
    const store = await readStore();
    return send(res, 200, { orders: store.orders });
  }

  const orderStatusMatch = url.pathname.match(/^\/api\/admin\/orders\/([^/]+)\/status$/);
  if (req.method === "PATCH" && orderStatusMatch) {
    if (!requireRole(req, res, ["owner", "manager", "operator"])) return;
    const payload = await readJson(req);
    const statuses = new Set(["new", "paid", "packed", "shipped", "completed", "cancelled"]);
    const result = await writeStore((store) => {
      const order = store.orders.find((item) => item.id === orderStatusMatch[1]);
      if (!order) throw Object.assign(new Error("Order not found"), { statusCode: 404 });
      if (!statuses.has(payload.status)) throw Object.assign(new Error("Invalid order status"), { statusCode: 422 });
      order.status = payload.status;
      order.updatedAt = new Date().toISOString();
      return { order };
    });
    return send(res, 200, { order: result.order });
  }

  if (req.method === "POST" && url.pathname === "/api/admin/products") {
    if (!requireRole(req, res, ["owner", "manager"])) return;
    const payload = await readJson(req);
    const result = await writeStore((store) => {
      const product = validateProductPayload(payload);
      product.id = `prd-${crypto.randomBytes(4).toString("hex")}`;
      store.products.unshift(product);
      return { product };
    });
    return send(res, 201, { product: publicProduct(result.product) });
  }

  const adminProductMatch = url.pathname.match(/^\/api\/admin\/products\/([^/]+)$/);
  if (req.method === "PATCH" && adminProductMatch) {
    if (!requireRole(req, res, ["owner", "manager"])) return;
    const payload = await readJson(req);
    const result = await writeStore((store) => {
      const index = store.products.findIndex((item) => item.id === adminProductMatch[1]);
      if (index === -1) throw Object.assign(new Error("Product not found"), { statusCode: 404 });
      store.products[index] = validateProductPayload(payload, store.products[index]);
      return { product: store.products[index] };
    });
    return send(res, 200, { product: publicProduct(result.product) });
  }

  if (req.method === "DELETE" && adminProductMatch) {
    if (!requireRole(req, res, ["owner", "manager"])) return;
    await writeStore((store) => {
      const index = store.products.findIndex((item) => item.id === adminProductMatch[1]);
      if (index === -1) throw Object.assign(new Error("Product not found"), { statusCode: 404 });
      store.products.splice(index, 1);
      return {};
    });
    return send(res, 204, "");
  }

  if (req.method === "GET" && url.pathname === "/api/admin/users") {
    if (!requireRole(req, res, ["owner"])) return;
    const store = await readStore();
    return send(res, 200, { users: store.adminUsers.map(sanitizeAdminUser) });
  }

  if (req.method === "POST" && url.pathname === "/api/admin/users") {
    if (!requireRole(req, res, ["owner"])) return;
    const payload = await readJson(req);
    const result = await writeStore((store) => {
      const user = validateUserPayload(payload);
      if (store.adminUsers.some((item) => item.username === user.username)) {
        throw Object.assign(new Error("username already exists"), { statusCode: 409 });
      }
      user.id = `usr-${crypto.randomBytes(4).toString("hex")}`;
      user.createdAt = new Date().toISOString();
      store.adminUsers.push(user);
      return { user };
    });
    return send(res, 201, { user: sanitizeAdminUser(result.user) });
  }

  const adminUserMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (req.method === "PATCH" && adminUserMatch) {
    const session = requireRole(req, res, ["owner"]);
    if (!session) return;
    const payload = await readJson(req);
    const result = await writeStore((store) => {
      const index = store.adminUsers.findIndex((item) => item.id === adminUserMatch[1]);
      if (index === -1) throw Object.assign(new Error("Admin user not found"), { statusCode: 404 });
      const updated = validateUserPayload(payload, store.adminUsers[index]);
      if (
        updated.username !== store.adminUsers[index].username &&
        store.adminUsers.some((item) => item.username === updated.username)
      ) {
        throw Object.assign(new Error("username already exists"), { statusCode: 409 });
      }
      const owners = store.adminUsers.filter((item) => item.role === "owner" && item.active !== false);
      const wasOnlyOwner = store.adminUsers[index].role === "owner" && owners.length === 1;
      if (wasOnlyOwner && (updated.role !== "owner" || updated.active === false)) {
        throw Object.assign(new Error("At least one active owner is required"), { statusCode: 409 });
      }
      updated.updatedAt = new Date().toISOString();
      store.adminUsers[index] = updated;
      if (updated.id === session.userId) {
        for (const [, activeSession] of sessions) {
          if (activeSession.userId === updated.id) {
            activeSession.username = updated.username;
            activeSession.displayName = updated.displayName;
            activeSession.role = updated.role;
          }
        }
      }
      if (updated.active === false) {
        for (const [token, activeSession] of sessions) {
          if (activeSession.userId === updated.id) sessions.delete(token);
        }
      }
      return { user: updated };
    });
    return send(res, 200, { user: sanitizeAdminUser(result.user) });
  }

  if (req.method === "DELETE" && adminUserMatch) {
    const session = requireRole(req, res, ["owner"]);
    if (!session) return;
    await writeStore((store) => {
      const index = store.adminUsers.findIndex((item) => item.id === adminUserMatch[1]);
      if (index === -1) throw Object.assign(new Error("Admin user not found"), { statusCode: 404 });
      if (store.adminUsers[index].id === session.userId) {
        throw Object.assign(new Error("You cannot delete your own account"), { statusCode: 409 });
      }
      const owners = store.adminUsers.filter((item) => item.role === "owner" && item.active !== false);
      if (store.adminUsers[index].role === "owner" && owners.length === 1) {
        throw Object.assign(new Error("At least one active owner is required"), { statusCode: 409 });
      }
      for (const [token, activeSession] of sessions) {
        if (activeSession.userId === store.adminUsers[index].id) sessions.delete(token);
      }
      store.adminUsers.splice(index, 1);
      return {};
    });
    return send(res, 204, "");
  }

  return sendError(res, 404, "API endpoint not found");
}

async function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));
  if (!filePath.startsWith(PUBLIC_DIR)) return sendError(res, 403, "Forbidden");
  try {
    const content = await fs.readFile(filePath);
    const type = mimeTypes[path.extname(filePath)] || "application/octet-stream";
    send(res, 200, content, { "content-type": type });
  } catch {
    const fallback = await fs.readFile(path.join(PUBLIC_DIR, "index.html"), "utf8");
    send(res, 200, fallback, { "content-type": mimeTypes[".html"] });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url);
    }
  } catch (error) {
    const status = error.statusCode || 500;
    sendError(res, status, error.message || "Internal server error");
  }
});

server.listen(PORT, () => {
  console.log(`Sales Suite running at http://localhost:${PORT}`);
  console.log(`Admin panel: http://localhost:${PORT}/admin.html`);
  console.log(`Admin login: ${ADMIN_USERNAME}`);
  console.log(`Admin password: ${ADMIN_PASSWORD}`);
});
