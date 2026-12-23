// ============================================================
//  학급 게시판
//  - 공지사항/익명 우체통: Firebase Firestore
//  - 출결: 우리말샘 핀에서 발행한 Firestore 문서(classboard/attendance)
//  - 일정: 우리말샘 핀의 학사일정 파일 자동 동기화
//  - 급식: NEIS 교육정보 개방 포털 API
// ============================================================
import {
  firebaseConfig, TEACHER_EMAIL, NEIS, ACADEMIC_CALENDAR_URL, BOARD_ID,
} from "./config.js";

const $ = (id) => document.getElementById(id);

// 사이트별 데이터 분리: 원본(BOARD_ID "")은 기존 이름 그대로, 복제본은 앞에 사이트 이름을 붙임
const DOC_PREFIX = BOARD_ID ? `${BOARD_ID}_` : "";           // Firestore 단일 문서 이름
const lsKey = (k) => (BOARD_ID ? `${BOARD_ID}.${k}` : k);    // 이 기기의 저장 키

// ---------- 공용 유틸 ----------
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function todayStr() { return ymd(new Date()); }
function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function daysDiff(dateStr) {
  return Math.round((parseYmd(dateStr) - parseYmd(todayStr())) / 86400000);
}
const DOW = "일월화수목금토";
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
let toastTimer = null;
function toast(msg, ms = 3000) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

// ---------- 테마 ----------
function initTheme() {
  const saved = localStorage.getItem("classboard.theme");
  const dark = saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(dark);
  $("theme-btn").addEventListener("click", () => {
    const nowDark = document.documentElement.dataset.theme !== "dark";
    applyTheme(nowDark);
    localStorage.setItem("classboard.theme", nowDark ? "dark" : "light");
  });
}
function applyTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("theme-btn").textContent = dark ? "☀️" : "🌙";
}

// ---------- 탭 ----------
function initTabs() {
  // 링크형 메뉴(📚 우리 반 책장)는 다른 페이지로 가므로 화면 전환에서 제외
  document.querySelectorAll(".navbtn[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => showView(btn.dataset.view));
  });
}
function showView(name) {
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  $(`view-${name}`).classList.remove("hidden");
  document.querySelectorAll(".navbtn").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === name));
  if (name === "meal" && !mealLoaded) loadMeals();
  if (name === "calendar" && !calLoaded) loadCalendar();
  if (name === "timetable" && !ttLoaded) loadTimetableIndex();
  if (name === "tools") {
    const active = document.querySelector(".tool-tab.active")?.dataset.tool || "pick";
    showTool(active);
  }
  if (name === "attcheck") subscribeAttCheck();
  updateNoticeBadge(); // 공지 탭을 열면 배지가 사라짐
}

// ============================================================
//  Firebase 초기화 / 교사 인증
// ============================================================
let fb = null;
let isTeacher = false;

async function initFirebase() {
  const appMod = await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js");
  const authMod = await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js");
  const fsMod = await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js");
  const app = appMod.initializeApp(firebaseConfig);
  // 인터넷이 약할 때도 본 공지·출결을 읽을 수 있게 기기에 저장 (IndexedDB를 못 쓰면 기존 방식)
  let db;
  try {
    db = fsMod.initializeFirestore(app, typeof indexedDB === "undefined" ? {} : {
      localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() }),
    });
  } catch {
    db = fsMod.getFirestore(app);
  }
  fb = { auth: authMod.getAuth(app), db, authMod, fs: fsMod };

  authMod.onAuthStateChanged(fb.auth, (user) => {
    isTeacher = !!user && user.email === TEACHER_EMAIL;
    if (user && !isTeacher) {
      toast("교사 계정이 아니어서 로그아웃합니다");
      authMod.signOut(fb.auth);
      return;
    }
    updateTeacherUI();
    if (isTeacher) {
      subscribeSecrets();
      subscribeSurveyResponses();
      setupTeacherClassData();
    } else {
      if (secretsUnsub) { secretsUnsub(); secretsUnsub = null; }
      if (surveyRespUnsub) { surveyRespUnsub(); surveyRespUnsub = null; surveyResponses = []; }
      teardownTeacherData();
    }
  });

  subscribeNotices();
  subscribeClassData();
  subscribeClassEvents();
  subscribeSurveys();
}

function updateTeacherUI() {
  $("teacher-badge").classList.toggle("hidden", !isTeacher);
  $("login-btn").classList.toggle("hidden", isTeacher);
  $("logout-btn").classList.toggle("hidden", !isTeacher);
  $("notice-add-btn").classList.toggle("hidden", !isTeacher);
  $("event-add-btn").classList.toggle("hidden", !isTeacher);
  $("roster-edit-btn").classList.toggle("hidden", !isTeacher);
  $("check-add-btn").classList.toggle("hidden", !isTeacher);
  $("classlink-btn-roster").classList.toggle("hidden", !isTeacher);
  $("classlink-btn-att").classList.toggle("hidden", !isTeacher);
  $("survey-add-btn").classList.toggle("hidden", !isTeacher);
  $("secret-teacher").classList.toggle("hidden", !isTeacher);
  $("secret-student").classList.toggle("hidden", isTeacher);
  renderNotices();
  applyRoster();
  renderAttendance();
  renderSurveys();
  if (calLoaded) renderCalendar();
}

async function login() {
  if (!fb) return;
  const { GoogleAuthProvider, signInWithPopup, signInWithRedirect } = fb.authMod;
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(fb.auth, provider);
  } catch (e) {
    if (["auth/popup-blocked", "auth/popup-closed-by-user",
         "auth/operation-not-supported-in-this-environment"].includes(e?.code)) {
      await signInWithRedirect(fb.auth, provider);
    } else {
      console.error(e);
      toast("로그인에 실패했습니다");
    }
  }
}

// ============================================================
//  우리 반 전용 공간 — 출결·명렬표 개인정보 보호
//  - 반 전용: classboard_class/{학급코드}_attendance | _roster | _checklists
//    학급 코드를 아는 사람만 읽을 수 있음(규칙에서 목록 조회 차단). 이름은 가린 형태(김*수)
//  - 교사 전용: classboard_teacher/settings {classKey} · roster {students: 실명}
//               · checklist_memos {memos: {항목id: {번호: 비고}}}
//  - 학생은 선생님이 나눠준 학급 링크(…/#k=코드)로 한 번 접속하면 이 기기에 코드가 저장됨
// ============================================================
const CLASS_KEY_STORE = lsKey("classboard.classKey");
const CLASS_DOCS = ["attendance", "roster", "checklists"];
let classKey = readStoredClassKey();
let classUnsubs = [];
let teacherUnsubs = [];

function readStoredClassKey() {
  try { return localStorage.getItem(CLASS_KEY_STORE); } catch { return null; }
}
function storeClassKey(k) {
  try { localStorage.setItem(CLASS_KEY_STORE, k); } catch { /* 저장 불가 환경 */ }
}
// 학급 링크로 들어오면 코드를 이 기기에 저장하고 주소창에서는 지움
function captureClassKeyFromUrl() {
  const m = /[#&]k=([A-Za-z0-9_-]{16,64})/.exec(location.hash);
  if (!m) return false;
  classKey = m[1];
  storeClassKey(classKey);
  history.replaceState(null, "", location.pathname + location.search);
  toast("우리 반 학급 링크가 이 기기에 저장되었습니다 🔒");
  return true;
}
// 학급 코드·서명 링크 토큰처럼 추측할 수 없는 무작위 문자열
function randomToken(len = 24) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => abc[b & 63]).join("");
}
function newClassKey() {
  return randomToken(24);
}
const classDoc = (name, key = classKey) => fb.fs.doc(fb.db, "classboard_class", `${key}_${name}`);
const teacherDoc = (name) => fb.fs.doc(fb.db, "classboard_teacher", `${DOC_PREFIX}${name}`);

// 학생 화면용 이름 가리기: ○○ → 김*수, 이수 → 이*, 남궁민수 → 남**수 ("(명단 외)" 같은 안내는 그대로)
function maskName(name) {
  const s = String(name ?? "").trim();
  if (/^\(.*\)$/.test(s)) return s;
  const ch = Array.from(s);
  if (ch.length <= 1) return s;
  if (ch.length === 2) return `${ch[0]}*`;
  return ch[0] + "*".repeat(ch.length - 2) + ch[ch.length - 1];
}
const maskStudents = (students) => students.map((s) => ({ no: s.no, name: maskName(s.name) }));
function maskAttendance(data) {
  const days = {};
  for (const [date, classes] of Object.entries(data.days || {})) {
    days[date] = {};
    for (const [k, list] of Object.entries(classes)) {
      days[date][k] = list.map((r) => ({ ...r, name: maskName(r.name) }));
    }
  }
  return { ...data, days };
}

function subscribeClassData() {
  classUnsubs.forEach((u) => u());
  classUnsubs = [];
  if (!classKey) {
    attData = null;
    rosterMasked = [];
    checklists = [];
    renderAttendance();
    applyRoster();
    return;
  }
  classUnsubs = [subscribeAttendance(), ...subscribeRoster()];
}

// 교사 로그인: 학급 코드 확인(없으면 생성) → 예전 공개 문서 이전 → 실명 명단·비고 구독
async function setupTeacherClassData() {
  try {
    const { getDoc, setDoc } = fb.fs;
    const snap = await getDoc(teacherDoc("settings"));
    let key = snap.exists() ? snap.data().classKey : null;
    if (!key) {
      key = newClassKey();
      await setDoc(teacherDoc("settings"), { classKey: key, createdAt: new Date().toISOString() }, { merge: true });
    }
    if (key !== classKey) {
      classKey = key;
      storeClassKey(key);
      subscribeClassData();
    }
    await migrateLegacyClassData();
  } catch (e) {
    console.error("우리 반 전용 공간 준비 실패", e);
    toast("우리 반 전용 공간을 열 수 없습니다 — README의 새 보안 규칙을 Firebase에 적용해 주세요", 7000);
    return;
  }
  subscribeTeacherData();
}

function subscribeTeacherData() {
  teacherUnsubs.forEach((u) => u());
  const { onSnapshot } = fb.fs;
  teacherUnsubs = [
    onSnapshot(teacherDoc("roster"),
      (snap) => {
        rosterFull = (snap.exists() && Array.isArray(snap.data().students)) ? snap.data().students : null;
        applyRoster();
      },
      (err) => console.error("실명 명단 불러오기 실패", err)),
    onSnapshot(teacherDoc("checklist_memos"),
      (snap) => {
        checklistMemos = (snap.exists() && snap.data().memos) || {};
        renderRoster();
      },
      (err) => console.error("비고 불러오기 실패", err)),
  ];
}
function teardownTeacherData() {
  teacherUnsubs.forEach((u) => u());
  teacherUnsubs = [];
  rosterFull = null;
  checklistMemos = {};
  applyRoster();
}

// 예전 공개 문서(classboard/attendance·roster·checklists)를 우리 반 전용 공간으로 옮기고 삭제
async function migrateLegacyClassData() {
  if (BOARD_ID) return; // 복제본은 원본의 예전 문서를 가져오지 않음
  const { doc, getDoc, setDoc, deleteDoc } = fb.fs;
  const olds = await Promise.all(CLASS_DOCS.map((id) => getDoc(doc(fb.db, "classboard", id))));
  if (!olds.some((s) => s.exists())) return;
  const [att, ros, chk] = olds;
  const now = new Date().toISOString();

  // 명단·제출 항목은 새 공간에 이미 있으면 그쪽이 최신
  if (ros.exists() && !(await getDoc(teacherDoc("roster"))).exists()) {
    const students = ros.data().students || [];
    await setDoc(teacherDoc("roster"), { students, updatedAt: now });
    await setDoc(classDoc("roster"), { students: maskStudents(students), updatedAt: now });
  }
  if (chk.exists() && !(await getDoc(classDoc("checklists"))).exists()) {
    const memos = {};
    const items = (chk.data().items || []).map((it) => {
      const checks = {};
      for (const [no, r] of Object.entries(it.checks || {})) {
        if (r?.c) checks[no] = { c: true };
        if (r?.m) (memos[it.id] ||= {})[no] = r.m;
      }
      return { ...it, checks };
    });
    await setDoc(teacherDoc("checklist_memos"), { memos, updatedAt: now });
    await setDoc(classDoc("checklists"), { items, updatedAt: now });
  }
  // 출결은 우리말샘 핀 예전 버전이 다시 발행했을 수 있으므로 더 최신일 때만 덮어씀
  if (att.exists()) {
    const cur = await getDoc(classDoc("attendance"));
    if (!cur.exists() || (att.data().updatedAt || "") > (cur.data().updatedAt || "")) {
      await setDoc(classDoc("attendance"), maskAttendance(att.data()));
    }
  }
  await Promise.all(olds.filter((s) => s.exists()).map((s) => deleteDoc(s.ref)));
  toast("출결·명렬표를 우리 반 전용 공간으로 옮겼습니다 🔒", 5000);
}

// ---- 교사: 학생용 학급 링크 ----
const classLink = () => `${location.origin}${location.pathname}#k=${classKey}`;

async function openClassLinkModal() {
  if (!classKey) { toast("학급 코드를 아직 불러오지 못했습니다"); return; }
  $("classlink-url").value = classLink();
  $("classlink-qr").innerHTML = "";
  $("classlink-modal").classList.remove("hidden");
  try { await ensureQRLib(); } catch (e) { toast(e.message); return; }
  new QRCode($("classlink-qr"), { text: classLink(), width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M });
}
async function copyClassLink() {
  try {
    await navigator.clipboard.writeText(classLink());
    toast("학급 링크를 복사했습니다 📋");
  } catch {
    $("classlink-url").select();
    toast("자동 복사가 막혀 있어요 — 선택된 주소를 직접 복사해 주세요");
  }
}
// 링크가 밖으로 새었을 때: 새 코드로 데이터를 옮기고 예전 코드의 문서는 삭제
async function rotateClassKey() {
  if (!confirm("새 학급 링크를 만들까요?\n지금까지 나눠 준 링크와 QR은 더 이상 열리지 않아서, 학생들에게 새 링크를 다시 나눠 줘야 합니다.")) return;
  const { getDoc, setDoc, deleteDoc } = fb.fs;
  const oldKey = classKey;
  const key = newClassKey();
  try {
    const snaps = await Promise.all(CLASS_DOCS.map((n) => getDoc(classDoc(n, oldKey))));
    await Promise.all(snaps.map((s, i) => (s.exists() ? setDoc(classDoc(CLASS_DOCS[i], key), s.data()) : null)));
    await setDoc(teacherDoc("settings"), { classKey: key, rotatedAt: new Date().toISOString() }, { merge: true });
    await Promise.all(snaps.filter((s) => s.exists()).map((s) => deleteDoc(s.ref)));
  } catch (e) {
    console.error("학급 링크 교체 실패", e);
    toast("새 링크 만들기에 실패했습니다", 5000);
    return;
  }
  classKey = key;
  storeClassKey(key);
  subscribeClassData();
  openClassLinkModal();
  toast("새 학급 링크를 만들었습니다. 학생들에게 다시 나눠 주세요 🔄", 5000);
}

// 학급 코드 없이 들어온 경우 출결·명렬표 대신 보여 줄 안내
function classLockedHtml() {
  return isTeacher
    ? `<div class="empty-state">🔒 우리 반 전용 공간을 여는 중입니다…<br/>계속 이 화면이면 README의 <b>새 보안 규칙</b>을 Firebase에 적용해 주세요.</div>`
    : `<div class="empty-state">🔒 우리 반만 볼 수 있는 메뉴예요.<br/>선생님이 나눠 준 <b>학급 링크</b>나 <b>QR</b>로 한 번 접속하면<br/>이 기기에서 계속 볼 수 있어요.</div>`;
}

// ============================================================
//  공지사항
// ============================================================
let notices = [];
let noticesLoadFailed = false;
let editingNoticeId = null;

// ---------- 새 공지 배지 ----------
// 마지막으로 본 공지 시각을 기기에 저장하고, 그보다 새로운 공지 수를 탭에 표시
const NOTICE_SEEN_KEY = lsKey("classboard.noticeSeenAt");
function storedNoticeSeen() {
  try { return localStorage.getItem(NOTICE_SEEN_KEY); } catch { return null; }
}
function markNoticesSeen() {
  const latest = notices.reduce((max, n) => Math.max(max, n.createdAt || 0), 0);
  const prev = Number(storedNoticeSeen()) || 0;
  try { localStorage.setItem(NOTICE_SEEN_KEY, String(Math.max(prev, latest))); } catch { /* 저장이 막힌 기기는 배지를 띄우지 않음 */ }
}
let noticesSnapshotReady = false; // 공지 목록을 한 번이라도 받은 뒤에만 배지를 계산
function updateNoticeBadge() {
  if (!noticesSnapshotReady) return;
  if (!$("view-notice").classList.contains("hidden")) markNoticesSeen();
  const seen = storedNoticeSeen();
  const fresh = seen === null ? 0 : notices.filter((n) => (n.createdAt || 0) > Number(seen)).length;
  const badge = $("notice-badge");
  badge.textContent = fresh > 9 ? "9+" : String(fresh);
  badge.classList.toggle("hidden", fresh === 0);
}

// http(s) 주소만 허용 (javascript: 등은 차단). 'forms.gle/..'처럼 주소만 적으면 https를 붙임
function safeHttpUrl(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch { return ""; }
}

function subscribeNotices() {
  const { collection, onSnapshot } = fb.fs;
  onSnapshot(collection(fb.db, "classboard_notices"),
    (snap) => {
      notices = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((n) => (n.board || "") === BOARD_ID); // 사이트별 공지
      noticesLoadFailed = false;
      noticesSnapshotReady = true;
      if (storedNoticeSeen() === null) markNoticesSeen(); // 처음 방문: 지금까지의 공지는 읽은 것으로
      renderNotices();
      updateNoticeBadge();
    },
    (err) => {
      console.error("공지 불러오기 실패", err);
      noticesLoadFailed = true;
      renderNotices();
    });
}

function ddayChip(deadline) {
  if (!deadline) return "";
  const diff = daysDiff(deadline);
  const [, m, d] = deadline.split("-").map(Number);
  const dateTxt = `${m}/${d}(${DOW[parseYmd(deadline).getDay()]})`;
  if (diff < 0) return `<span class="dday past">마감 · ${dateTxt}</span>`;
  if (diff === 0) return `<span class="dday today">오늘 마감! · ${dateTxt}</span>`;
  if (diff <= 3) return `<span class="dday soon">D-${diff} · ${dateTxt}</span>`;
  return `<span class="dday">D-${diff} · ${dateTxt}</span>`;
}

// 정렬: 고정 → 마감 임박 → 마감 없음(최신순) → 마감 지난 공지
function noticeOrder(a, b) {
  if (!!b.pinned - !!a.pinned) return !!b.pinned - !!a.pinned;
  const da = a.deadline ? daysDiff(a.deadline) : null;
  const db = b.deadline ? daysDiff(b.deadline) : null;
  const rank = (x) => (x === null ? 1 : x < 0 ? 2 : 0);
  if (rank(da) !== rank(db)) return rank(da) - rank(db);
  if (rank(da) === 0) return da - db;
  return (b.createdAt || 0) - (a.createdAt || 0);
}

function renderNotices() {
  const list = $("notice-list");
  if (noticesLoadFailed) {
    list.innerHTML = `<div class="empty-state">⚠️ 공지를 불러올 수 없습니다.<br/>
      <b>Firestore 보안 규칙</b>이 아직 설정되지 않았을 수 있어요. (README 참고)</div>`;
    return;
  }
  if (!notices.length) {
    list.innerHTML = `<div class="empty-state">아직 등록된 공지가 없습니다.</div>`;
    return;
  }
  list.innerHTML = [...notices].sort(noticeOrder).map((n) => {
    const items = (n.items || []).length
      ? `<div class="notice-items">📎 ${n.items.map((i) => `<span class="notice-item-chip">${escapeHtml(i)}</span>`).join("")}</div>`
      : "";
    const created = n.createdAt ? new Date(n.createdAt).toLocaleDateString("ko-KR") : "";
    const link = safeHttpUrl(n.link);
    const linkBtn = link
      ? `<a class="btn btn-ghost btn-sm notice-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">🔗 관련 링크 열기</a>` : "";
    const editBtn = isTeacher
      ? `<button class="btn btn-ghost btn-sm" data-edit="${n.id}">✏️ 수정</button>` : "";
    const confirmBtn = isTeacher && n.confirm
      ? `<button class="btn btn-ghost btn-sm" data-confirm="${n.id}">✍️ 확인 현황</button>` : "";
    return `<div class="notice-card ${n.pinned ? "pinned" : ""}">
      <div class="notice-top">
        <span class="notice-title">${n.pinned ? "📌 " : ""}${escapeHtml(n.title)}</span>
        ${n.confirm ? '<span class="confirm-chip">✍️ 확인 서명</span>' : ""}${ddayChip(n.deadline)}
      </div>
      <div class="notice-body">${escapeHtml(n.body)}</div>
      ${items}
      <div class="notice-foot">
        <span class="notice-date">${created} 등록</span>
        <span class="spacer"></span>${confirmBtn}${linkBtn}${editBtn}
      </div>
    </div>`;
  }).join("");
  list.querySelectorAll("[data-edit]").forEach((b) =>
    b.addEventListener("click", () => openNoticeModal(b.dataset.edit)));
  list.querySelectorAll("[data-confirm]").forEach((b) =>
    b.addEventListener("click", () => openConfirm(b.dataset.confirm)));
}

function openNoticeModal(id = null) {
  editingNoticeId = id;
  const n = id ? notices.find((x) => x.id === id) : null;
  $("notice-modal-title").textContent = n ? "공지 수정" : "공지 쓰기";
  $("nt-title").value = n?.title || "";
  $("nt-body").value = n?.body || "";
  $("nt-deadline").value = n?.deadline || "";
  $("nt-items").value = (n?.items || []).join(", ");
  $("nt-link").value = n?.link || "";
  $("nt-pinned").checked = !!n?.pinned;
  $("nt-confirm").checked = !!n?.confirm;
  $("nt-delete").classList.toggle("hidden", !n);
  $("nt-save").textContent = n ? "저장" : "등록";
  $("notice-modal").classList.remove("hidden");
}

async function saveNotice() {
  const title = $("nt-title").value.trim();
  const body = $("nt-body").value.trim();
  if (!title) { toast("제목을 입력해 주세요"); return; }
  const linkRaw = $("nt-link").value.trim();
  const link = safeHttpUrl(linkRaw);
  if (linkRaw && !link) { toast("링크 주소를 확인해 주세요 (http 또는 https 주소)", 4000); return; }
  const data = {
    title, body,
    deadline: $("nt-deadline").value || null,
    items: $("nt-items").value.split(",").map((s) => s.trim()).filter(Boolean),
    link: link || null,
    pinned: $("nt-pinned").checked,
    confirm: $("nt-confirm").checked,
  };
  const { doc, collection, addDoc, updateDoc } = fb.fs;
  try {
    if (editingNoticeId) {
      await updateDoc(doc(fb.db, "classboard_notices", editingNoticeId), data);
    } else {
      await addDoc(collection(fb.db, "classboard_notices"), { ...data, board: BOARD_ID, createdAt: Date.now() });
    }
    $("notice-modal").classList.add("hidden");
    toast("공지가 저장되었습니다 📢");
  } catch (e) {
    console.error(e);
    toast("저장 실패 — Firestore 규칙과 로그인 상태를 확인해 주세요", 5000);
  }
}

async function deleteNotice() {
  if (!editingNoticeId || !confirm("이 공지를 삭제할까요?")) return;
  const { doc, deleteDoc } = fb.fs;
  try {
    await deleteDoc(doc(fb.db, "classboard_notices", editingNoticeId));
    $("notice-modal").classList.add("hidden");
    toast("삭제되었습니다");
  } catch (e) { console.error(e); toast("삭제 실패"); }
}

// ============================================================
//  출결 — 우리말샘 핀이 발행한 classboard_class/{학급코드}_attendance 문서 구독
//  구조: { updatedAt, days: { "YYYY-MM-DD": { "학년-반": [{no, name(가린 이름), label, s}] } } }
// ============================================================
let attData = null;
let attLoadFailed = false;
let attDate = todayStr();

function subscribeAttendance() {
  const { onSnapshot } = fb.fs;
  return onSnapshot(classDoc("attendance"),
    (snap) => {
      attData = snap.exists() ? snap.data() : null;
      attLoadFailed = false;
      renderAttendance();
    },
    (err) => {
      console.error("출결 불러오기 실패", err);
      attLoadFailed = true;
      renderAttendance();
    });
}

function attClassKeys() {
  const keys = new Set();
  Object.values(attData?.days || {}).forEach((day) => Object.keys(day).forEach((k) => keys.add(k)));
  return [...keys].sort();
}

function renderAttendance() {
  const content = $("att-content");
  $("att-date").value = attDate;

  const d = parseYmd(attDate);
  const dayTxt = `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`;
  const evs = allEvents().filter((a) => a.date === attDate);
  const isWeekend = d.getDay() === 0 || d.getDay() === 6;
  const isHoliday = evs.some((a) => a.holiday);
  let info = dayTxt;
  if (evs.length) info += ` · 📌 ${evs.map((a) => a.title).join(" · ")}`;
  $("att-dayinfo").innerHTML = (isWeekend || isHoliday)
    ? `<span class="att-off">${info} — ${isWeekend ? "주말" : "휴일"}입니다</span>` : info;

  if (!classKey) {
    content.innerHTML = classLockedHtml();
    $("att-updated").textContent = "";
    return;
  }
  if (attLoadFailed) {
    content.innerHTML = `<div class="empty-state">⚠️ 출결 정보를 불러올 수 없습니다.<br/>
      <b>Firestore 보안 규칙</b>이 아직 설정되지 않았을 수 있어요. (README 참고)</div>`;
    return;
  }
  if (!attData) {
    content.innerHTML = `<div class="empty-state">아직 공유된 출결 데이터가 없습니다.<br/>
      선생님이 <b>우리말샘 핀 → 출결</b>에서 <b>게시판 공유</b>를 켜면 자동으로 표시됩니다.
      ${isTeacher ? "" : "<br/><span class=\"small\">(학급 링크가 바뀌었다면 선생님께 새 링크를 받아 주세요)</span>"}</div>`;
    $("att-updated").textContent = "";
    return;
  }

  if (attData.updatedAt) {
    $("att-updated").textContent =
      `마지막 업데이트: ${new Date(attData.updatedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
  }

  // 학급 선택
  const keys = attClassKeys();
  const sel = $("att-class");
  const prev = sel.value;
  sel.innerHTML = keys.map((k) => `<option value="${k}">${k.split("-").join("학년 ")}반</option>`).join("")
    || `<option value="">학급 없음</option>`;
  if (keys.includes(prev)) sel.value = prev;

  const records = attData.days?.[attDate]?.[sel.value] || [];
  if (!records.length) {
    content.innerHTML = `<div class="att-allpresent">🎉 특이사항 없음 — 전원 출석!</div>
      <p class="muted small" style="margin-top:8px;text-align:center;">(선생님이 아직 입력 전일 수도 있어요)</p>`;
    return;
  }

  // 요약 칩
  const counts = {};
  records.forEach((r) => { counts[r.label] = (counts[r.label] || 0) + 1; });
  const summary = Object.entries(counts)
    .map(([k, v]) => `<span class="att-sum-chip">${escapeHtml(k)} ${v}명</span>`).join("");

  const rows = [...records].sort((a, b) => (a.no || 0) - (b.no || 0)).map((r) => `
    <tr>
      <td>${escapeHtml(String(r.no ?? ""))}</td>
      <td>${escapeHtml(r.name)}</td>
      <td><span class="att-label ${r.s === "결석" ? "absent" : ""}">${escapeHtml(r.label)}</span></td>
    </tr>`).join("");

  content.innerHTML = `
    <div class="att-summary">${summary}</div>
    <div class="table-wrap">
      <table class="att-table">
        <thead><tr><th>번호</th><th>이름</th><th>구분</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function shiftAttDate(delta) {
  const d = parseYmd(attDate);
  d.setDate(d.getDate() + delta);
  attDate = ymd(d);
  renderAttendance();
}

// ============================================================
//  학사일정 — 우리말샘 핀의 academic-calendar.js 자동 동기화
//  + 학급 일정 — 교사가 게시판에서 직접 추가 (classboard/events 문서)
// ============================================================
let academicEvents = [];
let academicMeta = null;
let classEvents = [];
let editingEventId = null;
let calLoaded = false;
let calYear, calMonth; // month: 0-11

// 학교 학사일정 + 학급 일정 통합 목록 (학급 일정은 cls: true)
function allEvents() {
  return [
    ...academicEvents,
    ...classEvents.map((e) => ({ ...e, cls: true })),
  ];
}

function subscribeClassEvents() {
  const { doc, onSnapshot } = fb.fs;
  onSnapshot(doc(fb.db, "classboard", `${DOC_PREFIX}events`),
    (snap) => {
      classEvents = (snap.exists() && Array.isArray(snap.data().events)) ? snap.data().events : [];
      if (calLoaded) renderCalendar();
      renderAttendance();
    },
    (err) => console.error("학급 일정 불러오기 실패", err));
}

function openEventModal(id = null, presetDate = null) {
  editingEventId = id;
  const ev = id ? classEvents.find((e) => e.id === id) : null;
  $("event-modal-title").textContent = ev ? "학급 일정 수정" : "학급 일정 추가";
  $("ev-title").value = ev?.title || "";
  $("ev-date").value = ev?.date || presetDate || todayStr();
  $("ev-delete").classList.toggle("hidden", !ev);
  $("event-modal").classList.remove("hidden");
  $("ev-title").focus();
}

async function saveClassEvents(next, doneMsg) {
  const { doc, setDoc } = fb.fs;
  try {
    await setDoc(doc(fb.db, "classboard", `${DOC_PREFIX}events`), {
      events: next,
      updatedAt: new Date().toISOString(),
    });
    $("event-modal").classList.add("hidden");
    toast(doneMsg);
  } catch (e) {
    console.error(e);
    toast("저장 실패 — 교사 로그인 상태를 확인해 주세요", 5000);
  }
}

function saveClassEvent() {
  const title = $("ev-title").value.trim();
  const date = $("ev-date").value;
  if (!title) { toast("제목을 입력해 주세요"); return; }
  if (!date) { toast("날짜를 선택해 주세요"); return; }
  const next = [...classEvents];
  if (editingEventId) {
    const ev = next.find((e) => e.id === editingEventId);
    if (ev) { ev.title = title; ev.date = date; }
  } else {
    next.push({ id: `ev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, date, title });
  }
  saveClassEvents(next, "학급 일정이 저장되었습니다 🏫");
}

function deleteClassEvent() {
  if (!editingEventId || !confirm("이 학급 일정을 삭제할까요?")) return;
  saveClassEvents(classEvents.filter((e) => e.id !== editingEventId), "삭제되었습니다");
}

async function loadCalendarData() {
  try {
    const mod = await import(ACADEMIC_CALENDAR_URL);
    academicEvents = mod.academicEvents || [];
    academicMeta = mod.academicMeta || null;
  } catch (e) {
    console.error("학사일정 로딩 실패", e);
  }
}

function loadCalendar() {
  calLoaded = true;
  const now = new Date();
  calYear = now.getFullYear();
  calMonth = now.getMonth();
  renderCalendar();
}

function renderCalendar() {
  $("cal-meta").textContent = academicMeta
    ? `${academicMeta.label} · ${academicMeta.note || ""}` : "";
  $("cal-month-label").textContent = `${calYear}년 ${calMonth + 1}월`;

  const first = new Date(calYear, calMonth, 1);
  const start = new Date(calYear, calMonth, 1 - first.getDay());
  const today = todayStr();
  let html = DOW.split("").map((d, i) =>
    `<div class="cal-dow ${i === 0 ? "sun" : ""}">${d}</div>`).join("");

  for (let i = 0; i < 42; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const ds = ymd(d);
    const inMonth = d.getMonth() === calMonth;
    const evs = allEvents().filter((a) => a.date === ds);
    const cls = [
      "cal-cell",
      inMonth ? "" : "other",
      ds === today ? "today" : "",
      d.getDay() === 0 ? "sun" : "",
    ].join(" ");
    html += `<div class="${cls}">
      <span class="cal-daynum">${d.getDate()}</span>
      ${evs.map((e) => e.cls
        ? `<span class="cal-ev cls ${isTeacher ? "editable" : ""}" data-evid="${e.id}" title="${escapeHtml(e.title)}${isTeacher ? " (클릭하여 수정)" : ""}">🏫 ${escapeHtml(e.title)}</span>`
        : `<span class="cal-ev ${e.holiday ? "holiday" : ""}" title="${escapeHtml(e.title)}">${escapeHtml(e.title)}</span>`).join("")}
    </div>`;
  }
  $("cal-grid").innerHTML = html;

  // 다가오는 일정 (오늘부터 8건, 학교+학급 일정 통합)
  const upcoming = allEvents()
    .filter((a) => daysDiff(a.date) >= 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 8);
  $("cal-upcoming").innerHTML = upcoming.length
    ? upcoming.map((e) => {
        const diff = daysDiff(e.date);
        const d = parseYmd(e.date);
        return `<div class="upcoming-item">
          <span class="upcoming-dday">${diff === 0 ? "오늘" : `D-${diff}`}</span>
          <span>${e.cls ? "🏫 " : e.holiday ? "🔴 " : ""}${escapeHtml(e.title)}</span>
          <span class="spacer"></span>
          <span class="upcoming-date">${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})</span>
        </div>`;
      }).join("")
    : `<div class="empty-state">예정된 일정이 없습니다.</div>`;
}

function shiftCalMonth(delta) {
  calMonth += delta;
  if (calMonth < 0) { calMonth = 11; calYear--; }
  if (calMonth > 11) { calMonth = 0; calYear++; }
  renderCalendar();
}

// ============================================================
//  시간표 — 컴시간 뷰어(timetable) 데이터 직접 연동
//  같은 도메인(woorimalsam-lab.github.io)이라 data/*.json을 그대로 사용
// ============================================================
const TT_BASE = "https://woorimalsam-lab.github.io/timetable/";
const TT_DAYS = ["월", "화", "수", "목", "금"];
let ttLoaded = false;
let ttIndex = null;       // {school, current, weeks:[{start,label}]}
let ttWeekData = null;    // 선택된 주차의 시간표 데이터
let ttWeekCache = {};     // weekStart -> data

async function loadTimetableIndex() {
  ttLoaded = true;
  try {
    ttIndex = await (await fetch(`${TT_BASE}data/index.json?t=${Date.now()}`)).json();
  } catch (e) {
    console.error("시간표 목록 로딩 실패", e);
    $("tt-grid").innerHTML = `<div class="empty-state">⚠️ 시간표를 불러오지 못했습니다.<br/>잠시 후 다시 시도해 주세요.</div>`;
    return;
  }
  // 주차 선택 채우기 (기본: 오늘이 포함된 주 → current → 첫 번째)
  const weekSel = $("tt-week");
  weekSel.innerHTML = ttIndex.weeks.map((w) => `<option value="${w.start}">${w.label}</option>`).join("");

  // 학년 채우기
  $("tt-grade").innerHTML = [1, 2, 3].map((g) => `<option value="${g}">${g}학년</option>`).join("");

  // 오늘 날짜가 속한 주(월~일) 우선 선택, 없으면 index.current, 없으면 첫 번째
  const today = todayStr();
  const inWeek = ttIndex.weeks.find((w) => {
    const end = ymd(new Date(parseYmd(w.start).getTime() + 6 * 86400000));
    return today >= w.start && today <= end;
  });
  const defWeek = inWeek?.start
    || ttIndex.weeks.find((w) => w.start === ttIndex.current)?.start
    || ttIndex.weeks[0]?.start;
  if (defWeek) weekSel.value = defWeek;
  await loadTimetableWeek(defWeek);
}

async function loadTimetableWeek(weekStart) {
  if (!weekStart) return;
  const code = ttIndex.school.code;
  try {
    if (!ttWeekCache[weekStart]) {
      ttWeekCache[weekStart] = await (await fetch(`${TT_BASE}data/${code}_${weekStart}.json?t=${Date.now()}`)).json();
    }
    ttWeekData = ttWeekCache[weekStart];
  } catch (e) {
    console.error("시간표 주차 로딩 실패", e);
    $("tt-grid").innerHTML = `<div class="empty-state">⚠️ 이 주차의 시간표가 아직 없습니다.</div>`;
    return;
  }
  fillTtClasses();
  renderTimetable();
}

// 선택된 학년에 해당하는 반 목록 채우기
function ttClassList() {
  const set = new Set();
  for (const occ of Object.values(ttWeekData.per_teacher)) {
    for (const e of occ) { if (e.cls) set.add(e.cls); }
  }
  return [...set].sort((a, b) => {
    const [ag, ac] = a.split("-").map(Number), [bg, bc] = b.split("-").map(Number);
    return ag - bg || ac - bc;
  });
}
function fillTtClasses() {
  const grade = $("tt-grade").value;
  const classes = ttClassList().filter((c) => c.startsWith(grade + "-"));
  const prev = $("tt-class").value;
  $("tt-class").innerHTML = classes.map((c) => `<option value="${c}">${c.split("-")[1]}반</option>`).join("")
    || `<option value="">반 없음</option>`;
  if (classes.includes(prev)) $("tt-class").value = prev;
}

function renderTimetable() {
  const grid = $("tt-grid");
  if (!ttWeekData) return;
  const cls = $("tt-class").value;
  const times = ttWeekData.period_times || [];
  const maxP = ttWeekData.max_period ?? 6;

  // 오늘 요일 열 강조 (이번 주에 한해)
  const todayDow = new Date().getDay() - 1; // 월=0

  // 반별 시간표 맵 구성: map["day_period"] = {sub, teacher, changed}
  const map = {};
  if (cls) {
    for (const t of ttWeekData.teachers) {
      for (const e of (ttWeekData.per_teacher[t.idx] || [])) {
        if (e.cls === cls) map[`${e.day}_${e.period}`] = { sub: e.sub, teacher: t.name, changed: e.changed };
      }
    }
  }

  let head = `<tr><th class="tt-period-th">교시</th>`;
  TT_DAYS.forEach((d, i) => {
    head += `<th class="${i === todayDow ? "today-col" : ""}">${d}</th>`;
  });
  head += `</tr>`;

  let body = "";
  for (let p = 0; p <= maxP; p++) {
    const start = times[p] || "";
    body += `<tr><td class="tt-period-th">${p + 1}<small>${start}</small></td>`;
    for (let d = 0; d < 5; d++) {
      const cell = map[`${d}_${p}`];
      const todayCls = d === todayDow ? "today-col" : "";
      if (cell && cell.sub) {
        body += `<td class="tt-cell ${cell.changed ? "changed" : ""} ${todayCls}">
          <div class="tt-sub">${escapeHtml(cell.sub)}</div>
          <div class="tt-teacher">${escapeHtml(cell.teacher || "")}</div>
        </td>`;
      } else {
        body += `<td class="tt-cell ${todayCls}"><span class="tt-empty-cell">·</span></td>`;
      }
    }
    body += `</tr>`;
  }

  grid.innerHTML = `<table class="tt-table"><thead>${head}</thead><tbody>${body}</tbody></table>`;
  const total = Object.values(map).filter((c) => c.sub).length;
  $("tt-meta").textContent = cls
    ? `${ttWeekData.school?.name || ttIndex.school.name} · ${ttWeekData.week_label || ""} · ${cls.split("-")[0]}학년 ${cls.split("-")[1]}반 · 주당 ${total}시간`
    : "";
}

// ============================================================
//  급식 — NEIS 교육정보 개방 포털
// ============================================================
let mealLoaded = false;
let mealWeekOffset = 0;

function weekRange(offset) {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7) + offset * 7);
  const friday = new Date(monday);
  friday.setDate(monday.getDate() + 4);
  return [monday, friday];
}

async function loadMeals() {
  mealLoaded = true;
  const [mon, fri] = weekRange(mealWeekOffset);
  $("meal-week-label").textContent =
    `${mon.getMonth() + 1}/${mon.getDate()} ~ ${fri.getMonth() + 1}/${fri.getDate()}`;
  const list = $("meal-list");
  list.innerHTML = `<div class="empty-state">급식 정보를 불러오는 중…</div>`;

  const fmt = (d) => ymd(d).replaceAll("-", "");
  const url = `https://open.neis.go.kr/hub/mealServiceDietInfo?Type=json` +
    (NEIS.key ? `&KEY=${NEIS.key}` : "") +
    `&ATPT_OFCDC_SC_CODE=${NEIS.office}&SD_SCHUL_CODE=${NEIS.school}` +
    `&MLSV_FROM_YMD=${fmt(mon)}&MLSV_TO_YMD=${fmt(fri)}`;

  try {
    const res = await fetch(url);
    const json = await res.json();
    const rows = json.mealServiceDietInfo?.[1]?.row || [];
    renderMeals(mon, rows);
  } catch (e) {
    console.error("급식 로딩 실패", e);
    list.innerHTML = `<div class="empty-state">⚠️ 급식 정보를 불러오지 못했습니다.<br/>잠시 후 다시 시도해 주세요.</div>`;
  }
}

function formatDishes(ddish) {
  return (ddish || "").split(/<br\s*\/?>/i).map((line) => {
    const m = line.trim().match(/^(.*?)\s*(\([\d.]+\))?$/);
    const name = escapeHtml(m?.[1] || line.trim());
    const allergen = m?.[2] ? ` <span class="allergen">${escapeHtml(m[2])}</span>` : "";
    return name ? `<div>${name}${allergen}</div>` : "";
  }).join("");
}

function renderMeals(monday, rows) {
  const today = todayStr();
  const byDate = {};
  rows.forEach((r) => {
    const ds = `${r.MLSV_YMD.slice(0, 4)}-${r.MLSV_YMD.slice(4, 6)}-${r.MLSV_YMD.slice(6, 8)}`;
    (byDate[ds] ||= []).push(r);
  });

  let html = "";
  for (let i = 0; i < 5; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const ds = ymd(d);
    const meals = byDate[ds];
    const isToday = ds === today;
    const head = `<div class="meal-day">${d.getMonth() + 1}/${d.getDate()} (${DOW[d.getDay()]})
      ${isToday ? '<span class="meal-today-chip">오늘</span>' : ""}</div>`;
    if (!meals) {
      html += `<div class="meal-card ${isToday ? "today" : ""}">${head}
        <span class="muted small">급식 정보 없음 (휴일·방학 등)</span></div>`;
      continue;
    }
    const body = meals.map((r) => `
      ${meals.length > 1 ? `<div class="meal-kind">${escapeHtml(r.MMEAL_SC_NM)}</div>` : ""}
      <div class="meal-dishes">${formatDishes(r.DDISH_NM)}</div>
      ${r.CAL_INFO ? `<div class="meal-cal">🔥 ${escapeHtml(r.CAL_INFO)}</div>` : ""}
    `).join("");
    html += `<div class="meal-card ${isToday ? "today" : ""}">${head}${body}</div>`;
  }
  $("meal-list").innerHTML = html;
}

// ============================================================
//  명렬표 — 제출 항목별 체크리스트
//  반 전용(가린 이름): classboard_class/{학급코드}_roster { students: [{no, name}] }
//                      classboard_class/{학급코드}_checklists { items: [{id, title, createdAt, checks: {no: {c}}}] }
//  교사 전용: classboard_teacher/roster (실명) · classboard_teacher/checklist_memos (비고)
// ============================================================
let roster = [];            // 화면에 쓰는 명단: 교사는 실명, 학생은 가린 이름
let rosterMasked = [];
let rosterFull = null;      // 교사 로그인 시에만
let checklists = [];
let checklistMemos = {};    // 교사 전용 { 항목id: { 번호: 비고 } }
let activeChecklistId = null;
let editingChecklistId = null;
let checklistSaveTimer = null;
let memoSaveTimer = null;

function subscribeRoster() {
  const { onSnapshot } = fb.fs;
  return [
    onSnapshot(classDoc("roster"),
      (snap) => {
        rosterMasked = (snap.exists() && Array.isArray(snap.data().students)) ? snap.data().students : [];
        applyRoster();
      },
      (err) => console.error("명단 불러오기 실패", err)),
    onSnapshot(classDoc("checklists"),
      (snap) => {
        checklists = (snap.exists() && Array.isArray(snap.data().items)) ? snap.data().items : [];
        if (!checklists.some((i) => i.id === activeChecklistId)) activeChecklistId = checklists[0]?.id || null;
        renderRoster();
      },
      (err) => console.error("제출 항목 불러오기 실패", err)),
  ];
}

function applyRoster() {
  roster = (isTeacher && rosterFull) ? rosterFull : rosterMasked;
  renderRoster();
  if (acActive()) subscribeAttCheck(); // 명단이 바뀌면 서명 칸도 다시 맞춤
  else renderAttCheck();
}
// 교사 화면: 학생이 가린 이름으로 낸 응답도 번호로 실명을 찾아 보여 줌
function teacherName(no, fallback) {
  return rosterFull?.find((s) => s.no === no)?.name || fallback;
}

function renderRoster() {
  const itemsEl = $("check-items");
  const tableEl = $("check-table");
  if (!itemsEl) return;

  if (!classKey) {
    itemsEl.innerHTML = "";
    tableEl.innerHTML = classLockedHtml();
    return;
  }
  if (!checklists.length) {
    itemsEl.innerHTML = "";
    tableEl.innerHTML = `<div class="empty-state">아직 제출 항목이 없습니다.${isTeacher ? "<br/><b>+ 제출 항목</b> 버튼으로 추가해 보세요." : ""}</div>`;
    return;
  }

  itemsEl.innerHTML = checklists.map((i) =>
    `<button class="check-item-chip ${i.id === activeChecklistId ? "active" : ""}" data-cid="${i.id}">📋 ${escapeHtml(i.title)}</button>`).join("");
  itemsEl.querySelectorAll("[data-cid]").forEach((b) =>
    b.addEventListener("click", () => { activeChecklistId = b.dataset.cid; renderRoster(); }));

  const item = checklists.find((i) => i.id === activeChecklistId);
  if (!item) { tableEl.innerHTML = ""; return; }

  if (!roster.length) {
    tableEl.innerHTML = `<div class="empty-state">등록된 명단이 없습니다.${isTeacher ? "<br/><b>👥 명단 등록</b> 버튼으로 학생 명단을 올려 주세요." : "<br/>선생님이 명단을 등록하면 표시됩니다."}</div>`;
    return;
  }

  const checks = item.checks || {};
  const doneCount = roster.filter((s) => checks[String(s.no)]?.c).length;
  const editBtn = isTeacher
    ? `<button class="btn btn-ghost btn-sm" id="check-item-edit">✏️ 항목 수정</button>` : "";

  // 비고는 교사 전용 문서에만 있어 학생 화면에는 열 자체가 없음
  const memos = checklistMemos[item.id] || {};
  const rows = roster.map((s) => {
    const rec = checks[String(s.no)] || {};
    const checkCell = isTeacher
      ? `<button class="check-btn ${rec.c ? "done" : ""}" data-no="${s.no}">${rec.c ? "✓" : "·"}</button>`
      : `<button class="check-btn ${rec.c ? "done" : ""}" disabled>${rec.c ? "✓" : "·"}</button>`;
    const memoCell = isTeacher
      ? `<td><input class="check-memo" data-no="${s.no}" value="${escapeHtml(memos[String(s.no)] || "")}" placeholder="비고" maxlength="50" /></td>`
      : "";
    return `<tr><td>${s.no}</td><td>${escapeHtml(s.name)}</td><td>${checkCell}</td>${memoCell}</tr>`;
  }).join("");

  tableEl.innerHTML = `
    <div class="check-head">
      <h3>📋 ${escapeHtml(item.title)}</h3>
      <span class="check-progress">제출 ${doneCount} / ${roster.length}</span>
      <span class="spacer"></span>${editBtn}
    </div>
    <div class="check-table-wrap">
      <table class="att-table">
        <thead><tr><th>번호</th><th>이름</th><th>제출</th>${isTeacher ? "<th>비고 (선생님만)</th>" : ""}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;

  $("check-item-edit")?.addEventListener("click", () => openChecklistModal(item.id));
  if (isTeacher) {
    tableEl.querySelectorAll(".check-btn[data-no]").forEach((b) =>
      b.addEventListener("click", () => {
        const rec = (item.checks ||= {})[String(b.dataset.no)] ||= {};
        rec.c = !rec.c;
        renderRoster();
        scheduleChecklistSave();
      }));
    tableEl.querySelectorAll(".check-memo[data-no]").forEach((inp) =>
      inp.addEventListener("change", () => {
        const m = (checklistMemos[item.id] ||= {});
        const v = inp.value.trim();
        if (v) m[String(inp.dataset.no)] = v;
        else delete m[String(inp.dataset.no)];
        scheduleMemoSave();
      }));
  }
}

function scheduleChecklistSave() {
  clearTimeout(checklistSaveTimer);
  checklistSaveTimer = setTimeout(saveChecklists, 600);
}
async function saveChecklists() {
  const { setDoc } = fb.fs;
  try {
    await setDoc(classDoc("checklists"), {
      items: checklists,
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error(e);
    toast("저장 실패 — 교사 로그인 상태를 확인해 주세요", 5000);
  }
}
function scheduleMemoSave() {
  clearTimeout(memoSaveTimer);
  memoSaveTimer = setTimeout(saveChecklistMemos, 600);
}
async function saveChecklistMemos() {
  const { setDoc } = fb.fs;
  try {
    await setDoc(teacherDoc("checklist_memos"), {
      memos: checklistMemos,
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error(e);
    toast("비고 저장 실패 — 교사 로그인 상태를 확인해 주세요", 5000);
  }
}

function openChecklistModal(id = null) {
  editingChecklistId = id;
  const item = id ? checklists.find((i) => i.id === id) : null;
  $("checkitem-modal-title").textContent = item ? "제출 항목 수정" : "제출 항목 추가";
  $("ci-title").value = item?.title || "";
  $("ci-delete").classList.toggle("hidden", !item);
  $("checkitem-modal").classList.remove("hidden");
  $("ci-title").focus();
}
function saveChecklistItem() {
  const title = $("ci-title").value.trim();
  if (!title) { toast("항목 이름을 입력해 주세요"); return; }
  if (editingChecklistId) {
    const item = checklists.find((i) => i.id === editingChecklistId);
    if (item) item.title = title;
  } else {
    const id = `ci_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    checklists.push({ id, title, createdAt: Date.now(), checks: {} });
    activeChecklistId = id;
  }
  $("checkitem-modal").classList.add("hidden");
  renderRoster();
  saveChecklists().then(() => toast("제출 항목이 저장되었습니다 📋"));
}
function deleteChecklistItem() {
  if (!editingChecklistId || !confirm("이 제출 항목과 체크 기록을 삭제할까요?")) return;
  checklists = checklists.filter((i) => i.id !== editingChecklistId);
  if (checklistMemos[editingChecklistId]) {
    delete checklistMemos[editingChecklistId];
    saveChecklistMemos();
  }
  if (activeChecklistId === editingChecklistId) activeChecklistId = checklists[0]?.id || null;
  $("checkitem-modal").classList.add("hidden");
  renderRoster();
  saveChecklists().then(() => toast("삭제되었습니다"));
}

function openRosterModal() {
  $("roster-text").value = roster.map((s) => `${s.no} ${s.name}`).join("\n");
  $("roster-file").value = "";
  $("roster-file-result").classList.add("hidden");
  $("roster-modal").classList.remove("hidden");
  $("roster-text").focus();
}

// ---- 나이스 명렬표 파일 업로드 → 자동 인식 ----------------------
// 엑셀 처리 라이브러리는 파일을 올릴 때만 로드 (CDN 실패 시 2차 소스 폴백)
function ensureXLSX() {
  if (typeof XLSX !== "undefined") return Promise.resolve();
  const load = (src) => new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
  return load("https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js")
    .catch(() => load("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js"))
    .catch(() => { throw new Error("엑셀 처리 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요."); });
}

const cellStr = (v) => String(v ?? "").trim();

// 나이스 명렬표(여러 형식)에서 [{no, name}] 추출
function parseNeisRoster(data) {
  if (!Array.isArray(data) || !data.length) return { error: "파일이 비어있습니다" };

  // 1) 헤더 행 탐색: 위에서 30행 안에 '성명'/'이름' 칸이 있는 행
  let headerRow = -1, numberIdx = -1, nameIdx = -1;
  for (let r = 0; r < Math.min(data.length, 30); r++) {
    const row = data[r] || [];
    let nI = -1, nmI = -1;
    for (let i = 0; i < row.length; i++) {
      const h = cellStr(row[i]).replace(/\s+/g, "").toLowerCase();
      if (h === "번호" || h === "번" || h === "no" || h === "number") nI = i;
      if (h === "성명" || h === "이름" || h === "name") nmI = i;
    }
    if (nmI !== -1) { headerRow = r; numberIdx = nI; nameIdx = nmI; break; }
  }

  const students = [];
  const push = (no, name) => {
    name = cellStr(name);
    if (!name || /^\d+$/.test(name)) return;
    const n = parseInt(cellStr(no).replace(/번$/, ""), 10);
    students.push({ no: Number.isFinite(n) ? n : students.length + 1, name });
  };

  if (headerRow !== -1) {
    // 표 형식: 헤더 아래 행들에서 번호·성명 열 추출
    for (let i = headerRow + 1; i < data.length; i++) {
      const row = (data[i] || []).map(cellStr);
      if (!row.some(Boolean)) continue;
      push(numberIdx !== -1 ? row[numberIdx] : "", row[nameIdx]);
    }
  } else {
    // 사진명렬표 형식: "1번 ○○" 같은 셀이 흩어져 있음
    for (const row of data) {
      for (const cell of row || []) {
        const m = /^(\d{1,3})\s*번?\s+(.+)$/.exec(cellStr(cell));
        if (m && m[2].trim() && !/^\d+$/.test(m[2].trim())) push(m[1], m[2]);
      }
    }
  }

  if (!students.length) return { error: "학생을 찾지 못했습니다. '번호/성명' 열이 있는 명렬표인지 확인해 주세요." };
  // 번호 중복 제거(같은 번호는 첫 항목만) 후 정렬
  const seen = new Set();
  const unique = students.filter((s) => !seen.has(s.no) && seen.add(s.no));
  return { students: unique.sort((a, b) => a.no - b.no) };
}

async function importRosterFile(file) {
  const resultEl = $("roster-file-result");
  const show = (ok, msg) => {
    resultEl.classList.remove("hidden", "success", "error");
    resultEl.classList.add(ok ? "success" : "error");
    resultEl.textContent = `${ok ? "✅" : "❌"} ${msg}`;
  };
  try {
    await ensureXLSX();
    const isExcel = /\.xlsx?$|\.xls$/i.test(file.name);
    const content = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader.onerror = () => reject(new Error("파일을 읽을 수 없습니다"));
      if (isExcel) reader.readAsArrayBuffer(file);
      else reader.readAsText(file);
    });
    const wb = isExcel
      ? XLSX.read(new Uint8Array(content), { type: "array" })
      : XLSX.read(content, { type: "string" });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" });
    const result = parseNeisRoster(rows);
    if (result.error) { show(false, result.error); return; }
    $("roster-text").value = result.students.map((s) => `${s.no} ${s.name}`).join("\n");
    show(true, `${result.students.length}명을 인식했습니다. 아래 명단을 확인하고 [저장]을 눌러 주세요.`);
  } catch (e) {
    console.error("명렬표 파일 처리 실패", e);
    show(false, e.message || "파일 처리 중 오류가 발생했습니다");
  }
}
async function saveRoster() {
  const lines = $("roster-text").value.split("\n").map((l) => l.trim()).filter(Boolean);
  const students = lines.map((line, idx) => {
    const m = line.match(/^(\d+)[.)]?\s+(.+)$/);
    return m ? { no: Number(m[1]), name: m[2].trim() } : { no: idx + 1, name: line };
  }).sort((a, b) => a.no - b.no);
  if (!classKey) { toast("우리 반 전용 공간이 아직 준비되지 않았습니다 — README의 새 보안 규칙을 확인해 주세요", 6000); return; }
  const { setDoc } = fb.fs;
  const updatedAt = new Date().toISOString();
  try {
    // 실명은 교사 전용 문서에만, 학생이 보는 문서에는 가린 이름만 저장
    await setDoc(teacherDoc("roster"), { students, updatedAt });
    await setDoc(classDoc("roster"), { students: maskStudents(students), updatedAt });
    $("roster-modal").classList.add("hidden");
    toast(`명단 ${students.length}명이 저장되었습니다 👥`);
  } catch (e) {
    console.error(e);
    toast("저장 실패 — 교사 로그인 상태를 확인해 주세요", 5000);
  }
}

// ============================================================
//  설문조사
//  정의: classboard/surveys { items: [{id, title, open, createdAt, questions:[{q, type, options}]}] }
//  응답: classboard_survey_responses/{id} {surveyId, no, name, answers:[], createdAt}
//  → 응답 제출은 누구나, 열람·삭제·엑셀은 교사만 (Firestore 규칙)
// ============================================================
let surveys = [];
let surveyResponses = [];
let activeSurveyId = null;
let surveyRespUnsub = null;
let svDraft = [];   // 설문 만들기 모달의 질문 목록

function subscribeSurveys() {
  const { doc, onSnapshot } = fb.fs;
  onSnapshot(doc(fb.db, "classboard", `${DOC_PREFIX}surveys`),
    (snap) => {
      surveys = (snap.exists() && Array.isArray(snap.data().items)) ? snap.data().items : [];
      if (!surveys.some((s) => s.id === activeSurveyId)) activeSurveyId = null;
      renderSurveys();
    },
    (err) => console.error("설문 불러오기 실패", err));
}
function subscribeSurveyResponses() {
  if (surveyRespUnsub) return;
  const { collection, onSnapshot, query, orderBy } = fb.fs;
  const q = query(collection(fb.db, "classboard_survey_responses"), orderBy("createdAt", "asc"));
  surveyRespUnsub = onSnapshot(q, (snap) => {
    surveyResponses = snap.docs.map((d) => ({ rid: d.id, ...d.data() }))
      .filter((r) => (r.board || "") === BOARD_ID); // 사이트별 응답
    renderSurveys();
  }, (err) => console.error("설문 응답 불러오기 실패", err));
}

const surveyAnsweredKey = (id) => lsKey(`classboard.survey.${id}`);

function renderSurveys() {
  const listEl = $("survey-list");
  if (!listEl) return;
  const detailEl = $("survey-detail");
  const visible = isTeacher ? surveys : surveys.filter((s) => s.open);

  if (!visible.length) {
    listEl.innerHTML = `<div class="empty-state">진행 중인 설문이 없습니다.${isTeacher ? "<br/><b>+ 설문 만들기</b>로 시작해 보세요." : ""}</div>`;
    detailEl.innerHTML = "";
    return;
  }

  listEl.innerHTML = visible.map((s) => {
    const count = surveyResponses.filter((r) => r.surveyId === s.id).length;
    const answered = localStorage.getItem(surveyAnsweredKey(s.id));
    const status = s.open
      ? `<span class="survey-status">진행 중</span>`
      : `<span class="survey-status closed">마감</span>`;
    const meta = isTeacher
      ? `질문 ${s.questions.length}개 · 응답 ${count}명`
      : `질문 ${s.questions.length}개${answered ? " · ✅ 참여 완료" : ""}`;
    const actions = isTeacher ? `
      <div class="survey-actions">
        <button class="btn btn-ghost btn-sm" data-sv-excel="${s.id}">📥 엑셀</button>
        <button class="btn btn-ghost btn-sm" data-sv-toggle="${s.id}">${s.open ? "마감하기" : "다시 열기"}</button>
        <button class="btn btn-ghost btn-sm" data-sv-del="${s.id}">삭제</button>
      </div>` : "";
    return `<div class="survey-card ${s.id === activeSurveyId ? "active" : ""}" data-sv="${s.id}">
      <div class="survey-card-top"><span class="survey-title">📊 ${escapeHtml(s.title)}</span>${status}</div>
      <div class="survey-meta">${meta}</div>
      ${actions}
    </div>`;
  }).join("");

  listEl.querySelectorAll("[data-sv]").forEach((card) =>
    card.addEventListener("click", (e) => {
      if (e.target.closest("[data-sv-excel],[data-sv-toggle],[data-sv-del]")) return;
      activeSurveyId = activeSurveyId === card.dataset.sv ? null : card.dataset.sv;
      renderSurveys();
    }));
  listEl.querySelectorAll("[data-sv-excel]").forEach((b) =>
    b.addEventListener("click", () => exportSurveyExcel(b.dataset.svExcel)));
  listEl.querySelectorAll("[data-sv-toggle]").forEach((b) =>
    b.addEventListener("click", () => toggleSurveyOpen(b.dataset.svToggle)));
  listEl.querySelectorAll("[data-sv-del]").forEach((b) =>
    b.addEventListener("click", () => deleteSurvey(b.dataset.svDel)));

  const sv = visible.find((s) => s.id === activeSurveyId);
  if (!sv) { detailEl.innerHTML = ""; return; }
  detailEl.innerHTML = isTeacher ? surveyResultHtml(sv) : surveyFormHtml(sv);
  if (!isTeacher) bindSurveyForm(sv);
}

// ---- 학생: 설문 참여 폼 ----
function surveyFormHtml(sv) {
  if (!sv.open) return `<div class="empty-state">마감된 설문입니다.</div>`;
  if (localStorage.getItem(surveyAnsweredKey(sv.id))) {
    return `<div class="sv-done">✅ 이미 참여한 설문입니다. 고마워요!</div>`;
  }
  const who = roster.length
    ? `<label>나는 누구인가요?
        <select id="sv-who">
          <option value="">— 번호·이름 선택 —</option>
          ${roster.map((s) => `<option value="${s.no}|${escapeHtml(s.name)}">${s.no}번 ${escapeHtml(s.name)}</option>`).join("")}
        </select>
      </label>`
    : `<label>이름 <input id="sv-who-name" type="text" placeholder="이름을 입력하세요" maxlength="20" /></label>`;
  const qs = sv.questions.map((q, i) => {
    const body = q.type === "choice"
      ? `<div class="sv-choices">${q.options.map((op) =>
          `<label class="sv-choice"><input type="radio" name="svq${i}" value="${escapeHtml(op)}" /> ${escapeHtml(op)}</label>`).join("")}</div>`
      : `<textarea class="sv-text" data-qi="${i}" rows="2" maxlength="300" placeholder="답변을 입력하세요"></textarea>`;
    return `<div class="sv-q"><div class="sv-q-title">Q${i + 1}. ${escapeHtml(q.q)}</div>${body}</div>`;
  }).join("");
  return `<div class="sv-form">
    <h3>📊 ${escapeHtml(sv.title)}</h3>
    ${who}${qs}
    <div class="sv-submit-row"><button id="sv-submit" class="btn btn-primary">제출하기</button></div>
  </div>`;
}

function bindSurveyForm(sv) {
  $("sv-submit")?.addEventListener("click", async () => {
    let no = 0, name = "";
    if (roster.length) {
      const v = $("sv-who").value;
      if (!v) { toast("번호·이름을 선택해 주세요"); return; }
      const [n, nm] = v.split("|");
      no = Number(n); name = nm;
    } else {
      name = $("sv-who-name").value.trim();
      if (!name) { toast("이름을 입력해 주세요"); return; }
    }
    const answers = sv.questions.map((q, i) => {
      if (q.type === "choice") {
        return document.querySelector(`input[name="svq${i}"]:checked`)?.value || "";
      }
      return document.querySelector(`.sv-text[data-qi="${i}"]`)?.value.trim() || "";
    });
    if (answers.some((a) => !a)) { toast("모든 질문에 답해 주세요"); return; }
    const btn = $("sv-submit");
    btn.disabled = true;
    try {
      const { collection, addDoc, serverTimestamp } = fb.fs;
      await addDoc(collection(fb.db, "classboard_survey_responses"), {
        surveyId: sv.id, no, name, answers, board: BOARD_ID, createdAt: serverTimestamp(),
      });
      localStorage.setItem(surveyAnsweredKey(sv.id), "1");
      renderSurveys();
      toast("설문이 제출되었습니다. 고마워요! 📊");
    } catch (e) {
      console.error(e);
      btn.disabled = false;
      toast("제출에 실패했습니다. 잠시 후 다시 시도해 주세요.", 5000);
    }
  });
}

// ---- 교사: 결과 보기 ----
function surveyResultHtml(sv) {
  const resps = surveyResponses.filter((r) => r.surveyId === sv.id)
    .sort((a, b) => (a.no || 0) - (b.no || 0));
  if (!resps.length) return `<div class="empty-state">아직 응답이 없습니다.</div>`;

  const qHtml = sv.questions.map((q, i) => {
    if (q.type === "choice") {
      const counts = {};
      q.options.forEach((op) => { counts[op] = 0; });
      resps.forEach((r) => { const a = r.answers?.[i]; if (a in counts) counts[a]++; });
      const max = Math.max(...Object.values(counts), 1);
      const bars = q.options.map((op) => {
        const c = counts[op];
        const pct = Math.round((c / resps.length) * 100);
        return `<div class="sv-bar-row">
          <span class="sv-bar-label">${escapeHtml(op)}</span>
          <div class="sv-bar-track"><div class="sv-bar-fill" style="width:${(c / max) * 100}%"></div></div>
          <span class="sv-bar-count">${c}명 (${pct}%)</span>
        </div>`;
      }).join("");
      return `<div class="sv-result-q"><div class="sv-q-title">Q${i + 1}. ${escapeHtml(q.q)}</div>${bars}</div>`;
    }
    const items = resps.map((r) =>
      `<li><b>${r.no ? r.no + "번 " : ""}${escapeHtml(teacherName(r.no, r.name))}</b> — ${escapeHtml(r.answers?.[i] || "")}</li>`).join("");
    return `<div class="sv-result-q"><div class="sv-q-title">Q${i + 1}. ${escapeHtml(q.q)}</div><ul class="sv-text-answers">${items}</ul></div>`;
  }).join("");

  const names = resps.map((r) => `${r.no ? r.no + " " : ""}${escapeHtml(teacherName(r.no, r.name))}`).join(", ");
  return `<div class="sv-form">
    <h3>📊 ${escapeHtml(sv.title)} — 결과 (${resps.length}명 응답)</h3>
    ${qHtml}
    <p class="muted small" style="margin-top:14px;">참여: ${names}</p>
  </div>`;
}

async function exportSurveyExcel(id) {
  const sv = surveys.find((s) => s.id === id);
  if (!sv) return;
  const resps = surveyResponses.filter((r) => r.surveyId === id)
    .sort((a, b) => (a.no || 0) - (b.no || 0));
  if (!resps.length) { toast("아직 응답이 없습니다"); return; }
  try { await ensureXLSX(); } catch (e) { toast(e.message); return; }
  const header = ["번호", "이름", "제출 시각", ...sv.questions.map((q, i) => `Q${i + 1}. ${q.q}`)];
  const rows = resps.map((r) => [
    r.no || "", teacherName(r.no, r.name),
    r.createdAt?.toDate ? r.createdAt.toDate().toLocaleString("ko-KR") : "",
    ...sv.questions.map((_, i) => r.answers?.[i] ?? ""),
  ]);
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  ws["!cols"] = header.map((h, i) => ({ wch: i < 2 ? 8 : Math.min(Math.max(h.length * 2, 14), 40) }));
  XLSX.utils.book_append_sheet(wb, ws, "설문 결과");
  XLSX.writeFile(wb, `설문_${sv.title.slice(0, 20)}_${todayStr()}.xlsx`);
  toast("엑셀 파일이 다운로드되었습니다 📥");
}

async function toggleSurveyOpen(id) {
  const sv = surveys.find((s) => s.id === id);
  if (!sv) return;
  sv.open = !sv.open;
  await saveSurveys();
  toast(sv.open ? "설문을 다시 열었습니다" : "설문을 마감했습니다");
}
async function deleteSurvey(id) {
  if (!confirm("이 설문과 모든 응답을 삭제할까요?")) return;
  surveys = surveys.filter((s) => s.id !== id);
  if (activeSurveyId === id) activeSurveyId = null;
  await saveSurveys();
  // 응답도 함께 삭제 (교사 권한)
  const { doc, deleteDoc } = fb.fs;
  const targets = surveyResponses.filter((r) => r.surveyId === id);
  for (const r of targets) {
    try { await deleteDoc(doc(fb.db, "classboard_survey_responses", r.rid)); } catch (e) { console.error(e); }
  }
  toast("삭제되었습니다");
}
async function saveSurveys() {
  const { doc, setDoc } = fb.fs;
  try {
    await setDoc(doc(fb.db, "classboard", `${DOC_PREFIX}surveys`), {
      items: surveys,
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error(e);
    toast("저장 실패 — 교사 로그인 상태를 확인해 주세요", 5000);
  }
}

// ---- 교사: 설문 만들기 모달 ----
function renderSvDraft() {
  $("sv-questions").innerHTML = svDraft.map((q, i) => `
    <div class="sv-q-edit">
      <div class="sv-q-edit-top">
        <b>Q${i + 1}</b>
        <input type="text" data-dq="${i}" value="${escapeHtml(q.q)}" placeholder="질문 내용" maxlength="100" />
        <select data-dt="${i}">
          <option value="choice" ${q.type === "choice" ? "selected" : ""}>객관식</option>
          <option value="text" ${q.type === "text" ? "selected" : ""}>주관식</option>
        </select>
        <button class="btn btn-ghost btn-sm" data-dx="${i}" title="질문 삭제">✕</button>
      </div>
      ${q.type === "choice"
        ? `<input type="text" data-do="${i}" value="${escapeHtml(q.optionsRaw || "")}" placeholder="보기를 쉼표로 구분 (예: 놀이공원, 박물관, 영화관)" />`
        : ""}
    </div>`).join("");
  const box = $("sv-questions");
  box.querySelectorAll("[data-dq]").forEach((el) =>
    el.addEventListener("input", () => { svDraft[el.dataset.dq].q = el.value; }));
  box.querySelectorAll("[data-do]").forEach((el) =>
    el.addEventListener("input", () => { svDraft[el.dataset.do].optionsRaw = el.value; }));
  box.querySelectorAll("[data-dt]").forEach((el) =>
    el.addEventListener("change", () => { svDraft[el.dataset.dt].type = el.value; renderSvDraft(); }));
  box.querySelectorAll("[data-dx]").forEach((el) =>
    el.addEventListener("click", () => { svDraft.splice(el.dataset.dx, 1); renderSvDraft(); }));
}
function openSurveyModal() {
  $("sv-title").value = "";
  svDraft = [{ q: "", type: "choice", optionsRaw: "" }];
  renderSvDraft();
  $("survey-modal").classList.remove("hidden");
  $("sv-title").focus();
}
async function saveSurvey() {
  const title = $("sv-title").value.trim();
  if (!title) { toast("설문 제목을 입력해 주세요"); return; }
  const questions = [];
  for (const [i, d] of svDraft.entries()) {
    const q = d.q.trim();
    if (!q) { toast(`Q${i + 1} 질문 내용을 입력해 주세요`); return; }
    if (d.type === "choice") {
      const options = (d.optionsRaw || "").split(",").map((s) => s.trim()).filter(Boolean);
      if (options.length < 2) { toast(`Q${i + 1} 보기를 2개 이상 입력해 주세요`); return; }
      questions.push({ q, type: "choice", options });
    } else {
      questions.push({ q, type: "text", options: [] });
    }
  }
  if (!questions.length) { toast("질문을 1개 이상 추가해 주세요"); return; }
  const id = `sv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  surveys.push({ id, title, open: true, createdAt: Date.now(), questions });
  activeSurveyId = id;
  await saveSurveys();
  $("survey-modal").classList.add("hidden");
  toast("설문이 시작되었습니다 📊");
}

// ============================================================
//  도구 — 계산기 · 스톱워치 · 타이머 · 디데이
// ============================================================
// ---- 계산기 ----
let calcExpr = "";
function calcPress(key) {
  const disp = $("calc-display");
  if (key === "C") { calcExpr = ""; disp.value = "0"; return; }
  if (key === "back") { calcExpr = calcExpr.slice(0, -1); disp.value = calcExpr || "0"; return; }
  if (key === "=") {
    if (!calcExpr) return;
    try {
      const expr = calcExpr.replace(/%/g, "/100");
      if (!/^[\d+\-*/. ()]+$/.test(expr)) throw new Error("invalid");
      const result = Function(`"use strict"; return (${expr})`)();
      if (!isFinite(result)) throw new Error("infinity");
      calcExpr = String(Math.round(result * 1e10) / 1e10);
      disp.value = calcExpr;
    } catch {
      disp.value = "오류";
      calcExpr = "";
    }
    return;
  }
  // 연산자 연속 입력 방지
  if ("+-*/%".includes(key) && (!calcExpr || "+-*/.".includes(calcExpr.slice(-1)))) {
    if (!(key === "-" && !calcExpr)) return;
  }
  calcExpr += key;
  disp.value = calcExpr.replace(/\*/g, "×").replace(/\//g, "÷");
}

// ---- 스톱워치 ----
let swTimer = null, swStart = 0, swElapsed = 0, swLapCount = 0;
function swFormat(ms) {
  const m = Math.floor(ms / 60000), s = Math.floor(ms / 1000) % 60, ds = Math.floor(ms / 100) % 10;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${ds}`;
}
function swTick() { $("sw-display").textContent = swFormat(swElapsed + (Date.now() - swStart)); }
function swToggle() {
  if (swTimer) {
    swElapsed += Date.now() - swStart;
    clearInterval(swTimer); swTimer = null;
    $("sw-start").textContent = "▶ 시작";
  } else {
    swStart = Date.now();
    swTimer = setInterval(swTick, 100);
    $("sw-start").textContent = "⏸ 정지";
  }
}
function swLap() {
  if (!swTimer && !swElapsed) return;
  const now = swTimer ? swElapsed + (Date.now() - swStart) : swElapsed;
  swLapCount++;
  $("sw-laps").insertAdjacentHTML("afterbegin",
    `<li><span>랩 ${swLapCount}</span><span>${swFormat(now)}</span></li>`);
}
function swReset() {
  clearInterval(swTimer); swTimer = null;
  swElapsed = 0; swLapCount = 0;
  $("sw-display").textContent = "00:00.0";
  $("sw-start").textContent = "▶ 시작";
  $("sw-laps").innerHTML = "";
}

// ---- 타이머 ----
let tmTimer = null, tmRemain = 0;
function tmFormat(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}
function tmBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach((t) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.25, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
      osc.start(ctx.currentTime + t); osc.stop(ctx.currentTime + t + 0.22);
    });
  } catch { /* 소리 재생 불가 환경 */ }
}
function tmToggle() {
  if (tmTimer) {   // 일시정지
    clearInterval(tmTimer); tmTimer = null;
    $("timer-start").textContent = "▶ 계속";
    return;
  }
  if (tmRemain <= 0) {
    tmRemain = (Number($("timer-min").value) || 0) * 60 + (Number($("timer-sec").value) || 0);
    if (tmRemain <= 0) { toast("시간을 설정해 주세요"); return; }
  }
  $("timer-display").classList.remove("timeup");
  $("timer-display").textContent = tmFormat(tmRemain);
  $("timer-start").textContent = "⏸ 일시정지";
  tmTimer = setInterval(() => {
    tmRemain--;
    $("timer-display").textContent = tmFormat(Math.max(tmRemain, 0));
    if (tmRemain <= 0) {
      clearInterval(tmTimer); tmTimer = null;
      $("timer-start").textContent = "▶ 시작";
      $("timer-display").classList.add("timeup");
      tmBeep();
      toast("⏲️ 타이머 종료!", 5000);
    }
  }, 1000);
}
function tmReset() {
  clearInterval(tmTimer); tmTimer = null; tmRemain = 0;
  $("timer-display").classList.remove("timeup");
  $("timer-display").textContent = tmFormat((Number($("timer-min").value) || 0) * 60 + (Number($("timer-sec").value) || 0));
  $("timer-start").textContent = "▶ 시작";
}

// ---- 디데이 (이 기기에만 저장) ----
const DDAY_KEY = lsKey("classboard.ddays");
function loadDdays() {
  try { return JSON.parse(localStorage.getItem(DDAY_KEY)) || []; } catch { return []; }
}
function renderDdays() {
  const list = loadDdays().sort((a, b) => a.date.localeCompare(b.date));
  $("dday-list").innerHTML = list.length
    ? list.map((d) => {
        const diff = daysDiff(d.date);
        const label = diff === 0 ? "D-Day!" : diff > 0 ? `D-${diff}` : `D+${-diff}`;
        const dt = parseYmd(d.date);
        return `<div class="upcoming-item">
          <span class="upcoming-dday">${label}</span>
          <span>${escapeHtml(d.title)}</span>
          <span class="spacer"></span>
          <span class="upcoming-date">${dt.getFullYear()}.${dt.getMonth() + 1}.${dt.getDate()}</span>
          <button class="btn btn-ghost btn-sm" data-ddel="${d.id}">✕</button>
        </div>`;
      }).join("")
    : `<div class="empty-state">등록된 디데이가 없습니다.<br/>시험, 방학 등 기다리는 날을 추가해 보세요!</div>`;
  $("dday-list").querySelectorAll("[data-ddel]").forEach((b) =>
    b.addEventListener("click", () => {
      localStorage.setItem(DDAY_KEY, JSON.stringify(loadDdays().filter((d) => d.id !== b.dataset.ddel)));
      renderDdays();
    }));
}
function addDday() {
  const title = $("dday-title").value.trim();
  const date = $("dday-date").value;
  if (!title || !date) { toast("이름과 날짜를 입력해 주세요"); return; }
  const list = loadDdays();
  list.push({ id: `dd_${Date.now()}`, title, date });
  localStorage.setItem(DDAY_KEY, JSON.stringify(list));
  $("dday-title").value = "";
  renderDdays();
}

// ---- 뽑기 (랜덤 이름/번호) ----
let pickedSet = new Set();
function pickNames() {
  // 명렬표가 있으면 이름, 없으면 번호 범위
  if (roster.length) return roster.map((s) => `${s.no}번 ${s.name}`);
  const max = Math.max(1, Number($("pick-max").value) || 30);
  return Array.from({ length: max }, (_, i) => `${i + 1}번`);
}
function renderPickUI() {
  $("pick-range").classList.toggle("hidden", roster.length > 0);
  $("pick-sub").textContent = roster.length
    ? `명렬표 ${roster.length}명 중에서 뽑습니다`
    : "명렬표가 없어 번호로 뽑습니다";
}
function doPick() {
  const all = pickNames();
  const noRepeat = $("pick-norepeat").checked;
  let pool = noRepeat ? all.filter((n) => !pickedSet.has(n)) : all;
  if (!pool.length) {
    if (noRepeat) { toast("전원 다 뽑았어요! 기록을 초기화합니다"); pickedSet.clear(); pool = all; }
    else return;
  }
  const res = $("pick-result");
  res.classList.add("rolling");
  // 슬롯머신 효과: 여러 번 바꾸다 멈춤
  let ticks = 0;
  const iv = setInterval(() => {
    res.textContent = pool[Math.floor(Math.random() * pool.length)];
    if (++ticks >= 10) {
      clearInterval(iv);
      const chosen = pool[Math.floor(Math.random() * pool.length)];
      res.textContent = chosen;
      res.classList.remove("rolling");
      if (noRepeat) pickedSet.add(chosen);
      renderPickHistory();
    }
  }, 60);
}
function renderPickHistory() {
  const arr = [...pickedSet];
  $("pick-history").innerHTML = arr.length
    ? `<span class="pick-chip">뽑힌 ${arr.length}명</span>` + arr.map((n) => `<span class="pick-chip">${escapeHtml(n)}</span>`).join("")
    : "";
}

// ---- 모둠 편성 ----
function makeGroups() {
  if (!roster.length) { toast("먼저 명렬표에 명단을 등록해 주세요"); return; }
  const names = roster.map((s) => `${s.no}번 ${s.name}`);
  // 셔플 (Fisher–Yates)
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  const mode = $("group-mode").value;
  const num = Math.max(1, Number($("group-num").value) || 1);
  const groupCount = mode === "count" ? num : Math.ceil(names.length / num);
  const groups = Array.from({ length: groupCount }, () => []);
  names.forEach((n, i) => groups[i % groupCount].push(n));   // 균등 분배
  $("group-source").textContent = `총 ${names.length}명 → ${groupCount}개 모둠`;
  $("group-result").innerHTML = groups.map((g, i) =>
    `<div class="group-card"><h4>${i + 1}모둠 (${g.length}명)</h4><ul>${g.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul></div>`).join("");
}
function syncGroupLabel() {
  $("group-num-label").textContent = $("group-mode").value === "count" ? "모둠 수" : "모둠당 인원";
}

// ---- 주사위 ----
const DIE_PIPS = { // 3x3 그리드에서 눈 위치 (1~9 칸)
  1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9],
};
function dieHtml(v) {
  let cells = "";
  for (let c = 1; c <= 9; c++) cells += DIE_PIPS[v].includes(c) ? `<span class="pip"></span>` : `<span></span>`;
  return `<div class="die rolling">${cells}</div>`;
}
function rollDice() {
  const n = Math.min(5, Math.max(1, Number($("dice-count").value) || 1));
  const vals = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * 6));
  $("dice-display").innerHTML = vals.map(dieHtml).join("");
  $("dice-sum").textContent = n > 1 ? `합계 ${vals.reduce((a, b) => a + b, 0)}` : "";
}

// ---- 점수판 (기기별 저장) ----
const SCORE_KEY = lsKey("classboard.scores");
function loadScores() { try { return JSON.parse(localStorage.getItem(SCORE_KEY)) || []; } catch { return []; } }
function saveScores(arr) { localStorage.setItem(SCORE_KEY, JSON.stringify(arr)); }
function renderScores() {
  const arr = loadScores();
  $("score-board").innerHTML = arr.length
    ? arr.map((t) => `<div class="score-row">
        <span class="score-team">${escapeHtml(t.name)}</span>
        <button class="score-btn" data-sc-minus="${t.id}">−</button>
        <span class="score-num">${t.score}</span>
        <button class="score-btn plus" data-sc-plus="${t.id}">＋</button>
        <button class="score-del" data-sc-del="${t.id}" title="삭제">🗑️</button>
      </div>`).join("")
    : `<div class="empty-state">팀을 추가해 점수를 매겨 보세요.</div>`;
  $("score-board").querySelectorAll("[data-sc-plus]").forEach((b) => b.addEventListener("click", () => changeScore(b.dataset.scPlus, 1)));
  $("score-board").querySelectorAll("[data-sc-minus]").forEach((b) => b.addEventListener("click", () => changeScore(b.dataset.scMinus, -1)));
  $("score-board").querySelectorAll("[data-sc-del]").forEach((b) => b.addEventListener("click", () => {
    saveScores(loadScores().filter((t) => t.id !== b.dataset.scDel)); renderScores();
  }));
}
function changeScore(id, delta) {
  const arr = loadScores();
  const t = arr.find((x) => x.id === id);
  if (t) { t.score = Math.max(0, t.score + delta); saveScores(arr); renderScores(); }
}
function addScoreTeam() {
  const name = $("score-name").value.trim();
  if (!name) { toast("팀 이름을 입력해 주세요"); return; }
  const arr = loadScores();
  arr.push({ id: `t_${Date.now()}`, name, score: 0 });
  saveScores(arr);
  $("score-name").value = "";
  renderScores();
}

// ---- 원판 룰렛 ----
const ROU_COLORS = ["#3b6ef5", "#e04f5f", "#2e8b57", "#b7791f", "#7c5cd6", "#d6608f", "#2a9d8f", "#e07b39"];
let rouAngle = 0, rouSpinning = false;

function rouItems() {
  const raw = $("rou-items").value.split(",").map((s) => s.trim()).filter(Boolean);
  if (raw.length >= 2) return raw;
  if (roster.length >= 2) return roster.map((s) => s.name);
  return ["항목1", "항목2", "항목3", "항목4"];
}
function drawRoulette(items, angle) {
  const cv = $("rou-canvas"), ctx = cv.getContext("2d");
  const cx = cv.width / 2, cy = cv.height / 2, r = cv.width / 2 - 6;
  ctx.clearRect(0, 0, cv.width, cv.height);
  const seg = (Math.PI * 2) / items.length;
  items.forEach((it, i) => {
    const start = angle + i * seg;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, start + seg);
    ctx.closePath();
    ctx.fillStyle = ROU_COLORS[i % ROU_COLORS.length];
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.stroke();
    // 라벨
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(start + seg / 2);
    ctx.textAlign = "right";
    ctx.fillStyle = "#fff";
    ctx.font = `bold ${items.length > 12 ? 11 : 14}px sans-serif`;
    const label = it.length > 7 ? it.slice(0, 7) + "…" : it;
    ctx.fillText(label, r - 12, 5);
    ctx.restore();
  });
  // 중심 원
  ctx.beginPath();
  ctx.arc(cx, cy, 26, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = "#ddd";
  ctx.stroke();
  ctx.fillStyle = "#666";
  ctx.font = "16px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("🎡", cx, cy + 6);
}
function spinRoulette() {
  if (rouSpinning) return;
  const items = rouItems();
  rouSpinning = true;
  $("rou-result").textContent = "";
  const totalTurns = 5 + Math.random() * 3;         // 5~8바퀴
  const finalAngle = rouAngle + totalTurns * Math.PI * 2;
  const duration = 3200;
  const start = performance.now();
  const from = rouAngle;
  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const ease = 1 - Math.pow(1 - t, 3);            // ease-out
    rouAngle = from + (finalAngle - from) * ease;
    drawRoulette(items, rouAngle);
    if (t < 1) { requestAnimationFrame(frame); return; }
    rouSpinning = false;
    // 포인터(위쪽, -90도)가 가리키는 조각 계산
    const seg = (Math.PI * 2) / items.length;
    const pointer = ((-Math.PI / 2 - rouAngle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
    const idx = Math.floor(pointer / seg);
    $("rou-result").textContent = `🎉 ${items[idx]}`;
  }
  requestAnimationFrame(frame);
}

// ---- 대진표 ----
let brRounds = [];
function shuffleArr(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function makeBracket(shuffle) {
  const teams = $("br-teams").value.split("\n").map((s) => s.trim()).filter(Boolean);
  if (teams.length < 2) { toast("두 팀 이상 입력해 주세요"); return; }
  if (shuffle) shuffleArr(teams);
  let p = 1;
  while (p < teams.length) p *= 2;
  const slots = [...teams];
  while (slots.length < p) slots.push(null);      // 부전승 자리
  brRounds = [slots];
  for (let size = p / 2; size >= 1; size = Math.floor(size / 2)) {
    brRounds.push(Array(size).fill(null));
    if (size === 1) break;
  }
  // 부전승 자동 진출
  for (let i = 0; i < p; i += 2) {
    if (slots[i] && !slots[i + 1]) brRounds[1][i / 2] = slots[i];
    if (!slots[i] && slots[i + 1]) brRounds[1][i / 2] = slots[i + 1];
  }
  renderBracket();
}
function renderBracket() {
  const view = $("br-view");
  if (!brRounds.length) { view.innerHTML = ""; return; }
  const last = brRounds.length - 1;
  const roundName = (r) => {
    const remain = brRounds[r].length;
    if (r === last) return "🏆 우승";
    if (remain === 1) return "결승";
    if (remain === 2) return "준결승";
    return `${remain * 2}강`;
  };
  view.innerHTML = brRounds.map((round, r) => {
    if (r === last) {
      return `<div class="br-round"><div class="br-round-title">${roundName(r)}</div>
        <div class="br-champ">${round[0] ? "🏆 " + escapeHtml(round[0]) : "?"}</div></div>`;
    }
    let matches = "";
    for (let i = 0; i < round.length; i += 2) {
      const a = round[i], b = round[i + 1];
      const winner = brRounds[r + 1][i / 2];
      // 1라운드의 빈 칸은 '부전승', 이후 라운드의 빈 칸은 아직 미정
      const slot = (name) => name
        ? `<div class="br-slot ${winner === name ? "won" : ""}" data-name="${escapeHtml(name)}" data-r="${r}" data-m="${i / 2}">${escapeHtml(name)}</div>`
        : `<div class="br-slot empty">${r === 0 ? "부전승" : "미정"}</div>`;
      matches += `<div class="br-match">${slot(a)}${slot(b)}</div>`;
    }
    return `<div class="br-round"><div class="br-round-title">${roundName(r)}</div>${matches}</div>`;
  }).join("");
  view.querySelectorAll(".br-slot[data-name]").forEach((el) =>
    el.addEventListener("click", () => {
      const r = Number(el.dataset.r), m = Number(el.dataset.m);
      brRounds[r + 1][m] = el.dataset.name;
      // 이후 라운드에서 이 경기 결과에 의존하던 값 초기화
      for (let rr = r + 2; rr < brRounds.length; rr++) brRounds[rr] = brRounds[rr].map(() => null);
      renderBracket();
    }));
}

// ---- 종소리 (WebAudio 합성) ----
let bellCtx = null;
function bellAudio() {
  if (!bellCtx) bellCtx = new (window.AudioContext || window.webkitAudioContext)();
  return bellCtx;
}
function playNote(ctx, freq, start, dur, type = "sine", vol = 0.25) {
  const osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.connect(gain); gain.connect(ctx.destination);
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(vol, ctx.currentTime + start);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
  osc.start(ctx.currentTime + start);
  osc.stop(ctx.currentTime + start + dur + 0.05);
}
const NOTE = { C4: 261.6, D4: 293.7, E4: 329.6, F4: 349.2, G4: 392, A4: 440, B4: 493.9, C5: 523.3, E5: 659.3, G5: 784 };
function playBell(kind) {
  try {
    const ctx = bellAudio();
    if (ctx.state === "suspended") ctx.resume();
    if (kind === "school") {
      // 학교종이 땡땡땡: 솔솔라라 솔솔미
      [NOTE.G4, NOTE.G4, NOTE.A4, NOTE.A4, NOTE.G4, NOTE.G4, NOTE.E4].forEach((f, i) =>
        playNote(ctx, f, i * 0.28, 0.26));
    } else if (kind === "correct") {
      [NOTE.C5, NOTE.E5, NOTE.G5].forEach((f, i) => playNote(ctx, f, i * 0.12, 0.35));
    } else if (kind === "wrong") {
      playNote(ctx, 160, 0, 0.5, "square", 0.15);
      playNote(ctx, 130, 0.15, 0.5, "square", 0.15);
    } else if (kind === "fanfare") {
      [[NOTE.C4, 0], [NOTE.C4, 0.15], [NOTE.C4, 0.3], [NOTE.G4, 0.45], [NOTE.E5, 0.75], [NOTE.G5, 1.05]]
        .forEach(([f, t]) => playNote(ctx, f, t, 0.35, "triangle", 0.3));
    } else if (kind === "attention") {
      playNote(ctx, NOTE.G5, 0, 0.4);
      playNote(ctx, NOTE.C5, 0.25, 0.6);
    } else if (kind === "drum") {
      for (let i = 0; i < 16; i++) playNote(ctx, 90 + Math.random() * 30, i * 0.09, 0.08, "square", 0.18);
      playNote(ctx, NOTE.G5, 1.5, 0.6, "triangle", 0.3);
    }
  } catch (e) { console.error(e); toast("소리를 재생할 수 없습니다"); }
}

// ---- 소음측정기 ----
let noiseStream = null, noiseRaf = null, noiseAnalyser = null, noiseAudioCtx = null;
async function noiseToggle() {
  if (noiseStream) { noiseStop(); return; }
  try {
    noiseStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    console.error(e);
    $("noise-status").textContent = "⚠️ 마이크 사용이 거부되었습니다. 브라우저 설정에서 허용해 주세요.";
    return;
  }
  noiseAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const src = noiseAudioCtx.createMediaStreamSource(noiseStream);
  noiseAnalyser = noiseAudioCtx.createAnalyser();
  noiseAnalyser.fftSize = 1024;
  src.connect(noiseAnalyser);
  $("noise-toggle").textContent = "⏹ 측정 중지";
  const data = new Uint8Array(noiseAnalyser.fftSize);
  const tick = () => {
    noiseAnalyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) { const d = (v - 128) / 128; sum += d * d; }
    const rms = Math.sqrt(sum / data.length);
    const level = Math.min(100, Math.round(rms * 400));   // 체감 보정
    const th = Number($("noise-th").value);
    const bar = $("noise-bar");
    bar.style.width = `${level}%`;
    bar.classList.toggle("warn", level >= th * 0.7 && level < th);
    bar.classList.toggle("over", level >= th);
    if (level >= th) {
      $("noise-face").textContent = "🚨";
      $("noise-status").textContent = "너무 시끄러워요! 조용히 해주세요";
    } else if (level >= th * 0.7) {
      $("noise-face").textContent = "😬";
      $("noise-status").textContent = "조금 소란스러워요";
    } else {
      $("noise-face").textContent = "😊";
      $("noise-status").textContent = "좋아요, 잘하고 있어요";
    }
    noiseRaf = requestAnimationFrame(tick);
  };
  tick();
}
function noiseStop() {
  if (noiseRaf) cancelAnimationFrame(noiseRaf);
  noiseStream?.getTracks().forEach((t) => t.stop());
  noiseAudioCtx?.close();
  noiseStream = null; noiseRaf = null; noiseAudioCtx = null;
  const btn = $("noise-toggle");
  if (btn) btn.textContent = "🎤 측정 시작";
  $("noise-bar").style.width = "0%";
  $("noise-face").textContent = "🎤";
  $("noise-status").textContent = "마이크를 켜면 교실 소음을 측정합니다";
}

// ---- 시계 ----
let clockTimer = null;
function clockTick() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  $("clock-time").textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  $("clock-date").textContent = now.toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "long" });
}

// ---- 화이트보드 ----
let wbInit = false, wbDrawing = false, wbColor = "#1d2433", wbEraser = false;
function initWhiteboard() {
  if (wbInit) return;
  wbInit = true;
  const cv = $("wb-canvas");
  cv.width = cv.clientWidth;
  cv.height = cv.clientHeight;
  const ctx = cv.getContext("2d");
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const pos = (e) => {
    const r = cv.getBoundingClientRect();
    return [(e.clientX - r.left) * (cv.width / r.width), (e.clientY - r.top) * (cv.height / r.height)];
  };
  cv.addEventListener("pointerdown", (e) => {
    wbDrawing = true;
    cv.setPointerCapture(e.pointerId);
    const [x, y] = pos(e);
    ctx.beginPath();
    ctx.moveTo(x, y);
  });
  cv.addEventListener("pointermove", (e) => {
    if (!wbDrawing) return;
    const [x, y] = pos(e);
    ctx.globalCompositeOperation = wbEraser ? "destination-out" : "source-over";
    ctx.strokeStyle = wbColor;
    ctx.lineWidth = Number($("wb-size").value) * (wbEraser ? 3 : 1);
    ctx.lineTo(x, y);
    ctx.stroke();
  });
  const stop = () => { wbDrawing = false; };
  cv.addEventListener("pointerup", stop);
  cv.addEventListener("pointercancel", stop);
  document.querySelectorAll(".wb-color").forEach((b) =>
    b.addEventListener("click", () => {
      wbEraser = false;
      wbColor = b.dataset.color;
      document.querySelectorAll(".wb-color").forEach((x) => x.classList.toggle("active", x === b));
      $("wb-eraser").classList.remove("btn-primary");
    }));
  $("wb-eraser").addEventListener("click", () => {
    wbEraser = !wbEraser;
    $("wb-eraser").classList.toggle("btn-primary", wbEraser);
    if (wbEraser) document.querySelectorAll(".wb-color").forEach((x) => x.classList.remove("active"));
  });
  $("wb-clear").addEventListener("click", () => {
    if (confirm("판서를 모두 지울까요?")) ctx.clearRect(0, 0, cv.width, cv.height);
  });
}

// ---- QR 코드 ----
function ensureQRLib() {
  if (typeof QRCode !== "undefined") return Promise.resolve();
  const load = (src) => new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
  return load("https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js")
    .catch(() => load("https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js"))
    .catch(() => { throw new Error("QR 라이브러리를 불러오지 못했습니다"); });
}
async function makeQR() {
  const text = $("qr-text").value.trim();
  if (!text) { toast("주소나 문구를 입력해 주세요"); return; }
  try { await ensureQRLib(); } catch (e) { toast(e.message); return; }
  $("qr-out").innerHTML = "";
  new QRCode($("qr-out"), { text, width: 220, height: 220, correctLevel: QRCode.CorrectLevel.M });
}

function showTool(name) {
  document.querySelectorAll(".tool-panel").forEach((p) => p.classList.add("hidden"));
  $(`tool-${name}`).classList.remove("hidden");
  document.querySelectorAll(".tool-tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.tool === name));
  // 화면 전환 시 정리
  if (name !== "noise" && noiseStream) noiseStop();
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
  // 각 도구 초기화
  if (name === "dday") renderDdays();
  if (name === "pick") renderPickUI();
  if (name === "score") renderScores();
  if (name === "roulette") drawRoulette(rouItems(), rouAngle);
  if (name === "clock") { clockTick(); clockTimer = setInterval(clockTick, 500); }
  if (name === "board") initWhiteboard();
  if (name === "qr" && !$("qr-text").value) $("qr-text").value = new URL("./", location.href).href;
}

// ============================================================
//  익명 우체통
// ============================================================
let secretsUnsub = null;

async function sendSecret() {
  const text = $("secret-text").value.trim();
  if (!text) { toast("내용을 입력해 주세요"); return; }
  if (text.length > 1000) { toast("1,000자 이내로 줄여 주세요"); return; }
  const btn = $("secret-send-btn");
  btn.disabled = true;
  try {
    const { collection, addDoc, serverTimestamp } = fb.fs;
    await addDoc(collection(fb.db, "classboard_messages"), {
      text, board: BOARD_ID, createdAt: serverTimestamp(),
    });
    $("secret-text").value = "";
    $("secret-count").textContent = "0 / 1000";
    $("secret-done").classList.remove("hidden");
  } catch (e) {
    console.error(e);
    toast("전송에 실패했습니다. 잠시 후 다시 시도해 주세요.", 5000);
  } finally {
    btn.disabled = false;
  }
}

function subscribeSecrets() {
  if (secretsUnsub) return;
  const { collection, onSnapshot, query, orderBy } = fb.fs;
  const q = query(collection(fb.db, "classboard_messages"), orderBy("createdAt", "desc"));
  secretsUnsub = onSnapshot(q, (snap) => {
    const list = $("secret-list");
    const docs = snap.docs.filter((d) => (d.data().board || "") === BOARD_ID); // 사이트별 메시지
    if (!docs.length) {
      list.innerHTML = `<div class="empty-state">아직 받은 메시지가 없습니다.</div>`;
      return;
    }
    list.innerHTML = docs.map((d) => {
      const m = d.data();
      const when = m.createdAt?.toDate
        ? m.createdAt.toDate().toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })
        : "";
      return `<div class="secret-msg">${escapeHtml(m.text)}
        <div class="secret-msg-foot">
          <span class="secret-msg-date">💌 ${when}</span>
          <span class="spacer"></span>
          <button class="btn btn-ghost btn-sm" data-del="${d.id}">삭제</button>
        </div></div>`;
    }).join("");
    list.querySelectorAll("[data-del]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!confirm("이 메시지를 삭제할까요?")) return;
        const { doc, deleteDoc } = fb.fs;
        await deleteDoc(doc(fb.db, "classboard_messages", b.dataset.del));
      }));
  }, (err) => {
    console.error("메시지 불러오기 실패", err);
    $("secret-list").innerHTML = `<div class="empty-state">⚠️ 메시지를 불러올 수 없습니다. Firestore 규칙을 확인해 주세요.</div>`;
  });
}

// ============================================================
//  시작
// ============================================================
// ============================================================
//  출결 체크 — 담임이 날짜·교시별로 미인정 결석·지각·조퇴를 입력하고,
//  학생마다 만든 서명 링크를 보냄: 학부모용(role: parent) · 학생 본인용(role: student)
//  링크(…/#sign=토큰)로 들어온 사람은 그 학생 한 줄만 보고 서명함. 다른 학생의 기록은 볼 수 없음
//  - 출결 기록: classboard_attcheck/{접두사}check_{날짜}_{교시}  {marks: {번호: 상태}}  (교사만 읽기·쓰기)
//  - 서명 링크: classboard_signlink/{무작위 토큰}  {board, date, period, no, name(가린 이름), status, role, img?, signedAt?}
//    · 토큰을 아는 사람만 그 한 줄을 읽음 (목록 조회는 교사만)
//    · 아직 서명이 없을 때 img·signedAt만 한 번 쓸 수 있음. 지우기·상태 변경은 교사만
// ============================================================
const AC_STATUSES = ["미인정결석", "미인정지각", "미인정조퇴"];
const AC_CLASS = { 미인정결석: "absent", 미인정지각: "late", 미인정조퇴: "leave" };
let acDate = todayStr();
let acPeriod = "1";
let acMarks = {};     // 저장된 상태 (번호 -> 상태)
let acDraft = {};     // 교사가 고르는 중인 상태
let acDirty = false;  // 저장 안 된 변경이 있음
let acLinks = {};     // 교사: 번호 -> { parent: {id, status, img, signedAt}, student: {...} }
let acUnsubs = [];
let linkModal = null; // 교사: 열려 있는 서명 링크 {token, no, role}

let slToken = null;   // 서명 링크의 토큰
let slData = null;    // 서명 링크 문서 내용 (없으면 null)
let slLoaded = false;
let slErr = "";
let slInk = false;    // 서명 칸에 글씨가 한 번이라도 그려졌는지

const ROLES = ["parent", "student"];
const roleLabel = (role) => (role === "student" ? "학생" : "학부모");
const roleOf = (v) => (v && v.role === "student" ? "student" : "parent");
const acDoc = (name) => fb.fs.doc(fb.db, "classboard_attcheck", `${DOC_PREFIX}${name}`);
const signLinkDoc = (token) => fb.fs.doc(fb.db, "classboard_signlink", token);
const signLinkUrl = (token) => `${location.origin}${location.pathname}#sign=${token}`;
const acId = (date, period) => `check_${date}_${period}`;
const acActive = () => !$("view-attcheck").classList.contains("hidden");

function dayLabel(date, period) {
  const [, m, d] = String(date).split("-").map(Number);
  return `${m}월 ${d}일 (${DOW[parseYmd(date).getDay()]}) · ${period}교시`;
}
const acLabel = () => dayLabel(acDate, acPeriod);

function acResetDraft() {
  acDirty = false;
  acDraft = {};
}

// 교사만 이 날짜·교시의 출결과 서명 링크를 구독함. 학부모·학생은 구독하지 않음
function subscribeAttCheck() {
  acUnsubs.forEach((u) => u());
  acUnsubs = [];
  acLinks = {};
  if (!isTeacher) { renderAttCheck(); return; }
  const { onSnapshot, query, collection, where } = fb.fs;
  acUnsubs.push(onSnapshot(acDoc(acId(acDate, acPeriod)),
    (snap) => {
      acMarks = (snap.exists() && snap.data().marks) || {};
      if (!acDirty) acDraft = { ...acMarks };
      renderAttCheck();
    },
    (err) => console.error("출결 체크 불러오기 실패", err)));
  acUnsubs.push(onSnapshot(
    query(collection(fb.db, "classboard_signlink"),
      where("board", "==", BOARD_ID),
      where("date", "==", acDate),
      where("period", "==", acPeriod)),
    (snap) => {
      acLinks = {};
      snap.forEach((d) => {
        const v = d.data();
        keepBest(acLinks, String(v.no), roleOf(v), {
          id: d.id, status: v.status || "", img: v.img || null, signedAt: v.signedAt || null,
          createdAt: v.createdAt || "", expiresAt: v.expiresAt || null,
        });
      });
      renderAttCheck();
    },
    (err) => console.error("서명 링크 불러오기 실패", err)));
  renderAttCheck();
}

function renderAttCheck() {
  const wrap = $("ac-content");
  if (!wrap) return;
  renderAttExtra();
  $("ac-toolbar").classList.toggle("hidden", !isTeacher);
  $("ac-save").classList.toggle("hidden", !(isTeacher && roster.length));
  if (!isTeacher) {
    $("ac-label").textContent = "";
    wrap.innerHTML = `<div class="empty-state">🔒 출결 기록은 선생님만 볼 수 있어요.<br/>학부모님과 학생은 선생님이 보내 드린 <b>서명 링크</b>를 열어 주세요.</div>`;
    return;
  }
  $("ac-date").value = acDate;
  $("ac-period").value = acPeriod;
  $("ac-label").textContent = acLabel();
  if (!roster.length) {
    wrap.innerHTML = `<div class="empty-state">등록된 명단이 없습니다.<br/><b>👥 명단 등록</b>을 먼저 해 주세요.</div>`;
    return;
  }
  // 서명 칸: 저장된 출결이 있을 때만 의미가 있음
  const signCell = (no, saved, link, role, direct = false) => {
    if (!saved) return `<span class="muted small">—</span>`;
    if (link?.img) return `<img class="ac-sig" src="${escapeHtml(link.img)}" alt="${escapeHtml(roleLabel(role))} 서명" /> <button class="btn btn-ghost btn-sm" data-unsign="${no}" data-role="${role}">지우기</button>`;
    const open = linkIsOpen(link);
    const linkBtn = `<button class="btn btn-primary btn-sm" data-link="${no}" data-role="${role}">🔗 ${open ? "링크 보기" : link ? "새 링크 만들기" : "링크 만들기"}</button>`;
    const directBtn = direct ? ` <button class="btn btn-ghost btn-sm" data-direct="${no}">✍️ 직접 서명</button>` : "";
    return linkBtn + directBtn + (open ? ` <span class="muted small">서명 대기</span>` : link ? ` <span class="muted small">기간 지남</span>` : "");
  };
  const rows = roster.map((s) => {
    const no = String(s.no);
    const st = acDraft[no] || "";
    const saved = acMarks[no] || "";
    const byRole = acLinks[no] || {};
    const name = escapeHtml(s.name);
    const select = `<select class="ac-select" data-no="${no}" aria-label="${name} 출결">
           <option value="">정상</option>${AC_STATUSES.map((x) => `<option${x === st ? " selected" : ""}>${x}</option>`).join("")}
         </select>`;
    return `<tr><td>${s.no}</td><td>${name}</td><td>${select}</td>`
      + `<td>${signCell(no, saved, byRole.parent, "parent")}</td>`
      + `<td>${signCell(no, saved, byRole.student, "student", true)}</td></tr>`;
  }).join("");
  const note = acDirty
    ? `<p class="muted small" style="margin-top:10px;">바뀐 내용이 있어요. 💾 저장을 눌러 주세요.</p>`
    : `<p class="muted small" style="margin-top:10px;">🔗 링크는 학생마다 따로 만들어요. 학부모용은 학부모님께, 학생용은 학생 본인에게만 보내 주세요.</p>`;
  wrap.innerHTML = `<div class="ac-wrap"><table class="ac-table">
      <thead><tr><th>번호</th><th>이름</th><th>출결</th><th>학부모 서명</th><th>학생 서명</th></tr></thead>
      <tbody>${rows}</tbody></table></div>${note}`;
}

function acOnSelect(e) {
  const sel = e.target.closest("select[data-no]");
  if (!sel) return;
  if (sel.value) acDraft[sel.dataset.no] = sel.value;
  else delete acDraft[sel.dataset.no];
  acDirty = JSON.stringify(acDraft) !== JSON.stringify(acMarks);
  renderAttCheck();
}

// 출결 기록 저장 + 이미 만든 서명 링크(학부모·학생 모두)의 상태도 같이 맞춤
async function acSave() {
  const btn = $("ac-save");
  btn.disabled = true;
  try {
    const batch = fb.fs.writeBatch(fb.db);
    batch.set(acDoc(acId(acDate, acPeriod)),
      { date: acDate, period: acPeriod, marks: acDraft, updatedAt: new Date().toISOString() });
    for (const [no, byRole] of Object.entries(acLinks)) {
      const st = acDraft[no] || "";
      for (const link of Object.values(byRole)) {
        if (link.status !== st) batch.update(signLinkDoc(link.id), { status: st });
      }
    }
    await batch.commit();
    acMarks = { ...acDraft };
    acDirty = false;
    toast("출결 체크를 저장했습니다 ✅");
  } catch (e) {
    console.error(e);
    toast("저장 실패 — 교사 로그인과 Firestore 규칙을 확인해 주세요", 5000);
  } finally {
    btn.disabled = false;
    renderAttCheck();
  }
}

// ---- 교사: 학생별 서명 링크 (학부모용·학생용 따로) ----
async function acCreateLink(no, role) {
  const key = String(no);
  const s = roster.find((x) => String(x.no) === key);
  if (!s || !acMarks[key]) { toast("출결을 고르고 💾 저장한 뒤 링크를 만들어 주세요"); return null; }
  const token = randomToken();
  try {
    // 화면에는 가린 이름만 저장 (서명 링크를 연 사람이 실명을 보지 않도록)
    await fb.fs.setDoc(signLinkDoc(token), attLinkData(s, role));
    return token;
  } catch (e) {
    console.error(e);
    toast("서명 링크를 만들지 못했습니다 — 교사 로그인과 Firestore 규칙을 확인해 주세요", 5000);
    return null;
  }
}

async function acLinkFor(no, role = "parent") {
  if (!isTeacher) return;
  const existing = acLinks[String(no)]?.[role];
  if (linkIsOpen(existing)) return openLinkModal(no, existing.id, role);
  const token = await acCreateLink(no, role);
  if (token) openLinkModal(no, token, role);
}

// 교사 기기에서 학생이 직접 서명: 학생 서명 링크(없으면 만듦)에 바로 저장
async function acDirectSign(no) {
  if (!isTeacher) return;
  const link = acLinks[String(no)]?.student;
  if (link?.img) { toast("이미 학생 서명이 있어요. 먼저 지워 주세요."); return; }
  const token = linkIsOpen(link) ? link.id : await acCreateLink(no, "student");
  if (!token) return;
  dsOpen(no, token);
}

let dsTarget = null;  // 직접 서명 중인 {token, no}
let dsInk = false;
let dsPad = null;

function dsOpen(no, token) {
  const s = roster.find((x) => String(x.no) === String(no));
  dsTarget = { token, no: String(no) };
  dsInk = false;
  dsPad.clear();
  $("ds-title").textContent = `✍️ ${no}번 ${s?.name || ""} · 학생 직접 서명 · ${acLabel()}`;
  $("direct-sign-modal").classList.remove("hidden");
}

function dsClose() {
  $("direct-sign-modal").classList.add("hidden");
  dsTarget = null;
}

async function dsSave() {
  if (!dsTarget) return;
  if (!dsInk) { toast("서명을 먼저 해 주세요 ✍️"); return; }
  if (acLinks[dsTarget.no]?.student?.img) { toast("이미 학생 서명이 있어요. 먼저 지워 주세요."); return; }
  const btn = $("ds-save");
  btn.disabled = true;
  try {
    await fb.fs.updateDoc(signLinkDoc(dsTarget.token),
      { img: exportSignImage($("ds-canvas")), signedAt: Date.now() });
    toast("학생 서명을 저장했습니다 ✍️");
    dsClose();
  } catch (e) {
    console.error(e);
    toast("저장하지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
  } finally {
    btn.disabled = false;
  }
}

function closeLinkModal() {
  $("signlink-modal").classList.add("hidden");
  linkModal = null;
}

async function copySignLink() {
  const input = $("signlink-url");
  try {
    await navigator.clipboard.writeText(input.value);
    toast("서명 링크를 복사했습니다 📋");
  } catch {
    input.select();
    toast("자동 복사가 막혀 있어요 — 선택된 주소를 직접 복사해 주세요");
  }
}

// 잘못 보냈을 때: 서명이 없는 링크만 없앨 수 있음 (서명 이미지가 함께 사라지지 않도록)
async function revokeSignLink() {
  if (!linkModal) return;
  const { token, no, role } = linkModal;
  if (!confirm(`${no}번 ${roleLabel(role)} 서명 링크를 없앨까요?\n이 링크로는 더 이상 열리지 않아요. 새 링크는 다시 만들 수 있어요.`)) return;
  try {
    await fb.fs.deleteDoc(signLinkDoc(token));
    toast("서명 링크를 없앴습니다");
    closeLinkModal();
  } catch (e) {
    console.error(e);
    toast("없애지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
  }
}

// 교사: 서명 지우기 (다시 서명할 수 있게 됨)
async function acRemoveSign(no, role = "parent") {
  const link = acLinks[String(no)]?.[role];
  if (!isTeacher || !link?.img) return;
  if (!confirm(`${no}번 ${roleLabel(role)} 서명을 지울까요?\n지운 뒤에는 같은 링크로 다시 서명할 수 있어요.`)) return;
  try {
    const { updateDoc, deleteField } = fb.fs;
    await updateDoc(signLinkDoc(link.id), { img: deleteField(), signedAt: deleteField() });
    toast("서명을 지웠습니다");
  } catch (e) {
    console.error(e);
    toast("삭제 실패 — 교사 로그인을 확인해 주세요", 4000);
  }
}

// ---- 서명 링크로 들어온 화면 (학부모·학생 공통) ----
// 학급 링크와 달리 학급 코드를 저장하지 않음. 이 주소로 열린 화면에서는 그 학생 한 줄만 다룸
function captureSignTokenFromUrl() {
  const m = /[#&]sign=([A-Za-z0-9_-]{16,64})/.exec(location.hash);
  if (!m) return false;
  slToken = m[1];
  return true;
}

function subscribeSignLink() {
  if (!fb) {
    slErr = "서버에 연결하지 못했어요. 잠시 후 다시 열어 주세요.";
    slLoaded = true;
    slData = null;
    renderSignLink();
    return;
  }
  renderSignLink();
  fb.fs.onSnapshot(signLinkDoc(slToken),
    (snap) => {
      slLoaded = true;
      slData = snap.exists() ? snap.data() : null;
      renderSignLink();
    },
    (err) => {
      console.error("서명 링크 불러오기 실패", err);
      slErr = err?.code === "permission-denied"
        ? "이 서명 링크는 기간이 지났거나 더 이상 열 수 없어요.<br/>선생님께 새 링크를 받아 주세요."
        : "서명 링크를 불러오지 못했어요. 잠시 후 다시 열어 주세요.";
      slLoaded = true;
      slData = null;
      renderSignLink();
    });
}

// ---- 서명 칸(캔버스) ----
function clearSignPad(c) {
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.lineWidth = 7;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = "#1d2433";
}

function canvasPoint(c, e) {
  const r = c.getBoundingClientRect();
  return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)];
}

// 서명을 480×192 PNG로 줄임. 문서 크기 제한(300,000자) 안에 들도록 JPEG로 낮춤
function exportSignImage(c) {
  const out = document.createElement("canvas");
  out.width = 480;
  out.height = 192;
  const g = out.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, out.width, out.height);
  g.drawImage(c, 0, 0, out.width, out.height);
  let url = out.toDataURL("image/png");
  if (url.length > 290000) url = out.toDataURL("image/jpeg", 0.8);
  if (url.length > 290000) url = out.toDataURL("image/jpeg", 0.5);
  return url;
}

async function saveSignLink() {
  if (!slInk) { toast("서명을 먼저 해 주세요 ✍️"); return; }
  if (!slData || slData.img) return;
  const btn = $("sl-save");
  btn.disabled = true;
  try {
    // 규칙상 아직 서명이 없을 때만 img·signedAt을 쓸 수 있음
    await fb.fs.updateDoc(signLinkDoc(slToken),
      { img: exportSignImage($("sl-canvas")), signedAt: Date.now() });
    toast("서명이 저장되었습니다 ✍️");
  } catch (e) {
    console.error(e);
    toast("서명을 저장하지 못했습니다. 이미 서명되었거나 연결을 확인해 주세요.", 5000);
  } finally {
    btn.disabled = false;
  }
}

// 서명 칸 공통: 손가락·마우스로 그리기. 글씨가 한 번이라도 그려지면 onInk 호출
function attachPad(c, onInk) {
  clearSignPad(c);
  let drawing = false;
  let last = null;
  c.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    drawing = true;
    c.setPointerCapture(e.pointerId);
    last = canvasPoint(c, e);
  });
  c.addEventListener("pointermove", (e) => {
    if (!drawing) return;
    const [x, y] = canvasPoint(c, e);
    const g = c.getContext("2d");
    g.beginPath();
    g.moveTo(last[0], last[1]);
    g.lineTo(x, y);
    g.stroke();
    last = [x, y];
    onInk();
  });
  const endDraw = () => { drawing = false; };
  c.addEventListener("pointerup", endDraw);
  c.addEventListener("pointercancel", endDraw);
  return { clear: () => clearSignPad(c) };
}

function bindSignPad() {
  const pad = attachPad($("sl-canvas"), () => { slInk = true; });
  $("sl-clear").addEventListener("click", () => { pad.clear(); slInk = false; });
  $("sl-save").addEventListener("click", saveSignLink);
}

// ============================================================
//  서명 링크 공통: 만료일, 보내기, 인쇄 (출결·공지 확인 서명에서 같이 씀)
//  - 서명 링크에는 만료일(expiresAt)이 있음. 지난 링크는 열리지 않음 (규칙에서도 막음)
//  - 만료일이 없는 예전 링크는 지금처럼 계속 열림
// ============================================================
const LINK_DAYS = 30;                       // 출결 서명 링크: 만든 날부터 30일
const DAY_MS = 24 * 60 * 60 * 1000;
const linkIsOpen = (v) => !!v && (!v.expiresAt || Date.now() < v.expiresAt);
// 같은 학생·역할 링크가 여럿이면 고르는 순서: 서명 있음 > 열림 > 최신
const linkRank = (v) => (v.img ? 2 : 0) + (linkIsOpen(v) ? 1 : 0);
const fmtDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
};

function keepBest(map, no, role, link) {
  map[no] = map[no] || {};
  const cur = map[no][role];
  if (!cur) { map[no][role] = link; return; }
  const a = linkRank(link);
  const b = linkRank(cur);
  if (a > b || (a === b && (link.createdAt || "") > (cur.createdAt || ""))) map[no][role] = link;
}

function linkMetaText(link) {
  if (!link || !link.createdAt) return "";
  const made = fmtDay(new Date(link.createdAt).getTime());
  const until = !link.expiresAt
    ? "만료 없음"
    : linkIsOpen(link) ? `${fmtDay(link.expiresAt)}까지 열림` : "⌛ 기간이 지났어요 — 새 링크를 만들어 주세요";
  return `만든 날 ${made} · ${until}`;
}

// 출결 서명 링크 한 장의 내용. 이름은 가린 형태로만 저장
function attLinkData(s, role) {
  const now = Date.now();
  return {
    board: BOARD_ID, date: acDate, period: acPeriod, no: s.no, name: maskName(s.name),
    status: acMarks[String(s.no)] || "", role,
    createdAt: new Date(now).toISOString(), expiresAt: now + LINK_DAYS * DAY_MS,
  };
}

// 공지 확인 서명 링크 한 장의 내용 (학부모). 마감이 있으면 마감 뒤 7일까지 열림
function noticeLinkData(s, notice) {
  const now = Date.now();
  const afterDeadline = notice.deadline ? parseYmd(notice.deadline).getTime() + 7 * DAY_MS : 0;
  return {
    board: BOARD_ID, kind: "notice", noticeId: notice.id, title: String(notice.title || "").slice(0, 100),
    deadline: notice.deadline || null, no: s.no, name: maskName(s.name), role: "parent",
    createdAt: new Date(now).toISOString(), expiresAt: Math.max(now + LINK_DAYS * DAY_MS, afterDeadline),
  };
}

// 열려 있는 링크가 있으면 그 토큰을, 없으면 새로 만들어 토큰을 돌려줌 (실패하면 null)
async function openOrCreateLink(no, role) {
  const cur = acLinks[String(no)]?.[role];
  if (linkIsOpen(cur)) return cur.id;
  return acCreateLink(no, role);
}

// 학부모에게 링크 보내기: 휴대폰은 문자·카톡 공유창, 그 밖에는 보낼 내용을 복사
async function shareLink(url, text) {
  const body = `${text}\n${url}`;
  if (navigator.share) {
    try { await navigator.share({ text: body }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }
  }
  try {
    await navigator.clipboard.writeText(body);
    toast("보낼 내용을 복사했습니다 📋 문자·카톡에 붙여넣어 주세요", 4000);
  } catch {
    toast("자동 복사가 막혀 있어요 — 링크를 직접 복사해 주세요", 4000);
  }
}

// 인쇄용 영역(#print-area)만 남기고 인쇄. 끝나면 원래 화면으로 돌아감
function printArea() {
  document.body.classList.add("printing");
  const done = () => {
    document.body.classList.remove("printing");
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  window.print();
}

// ---- 출결: 아직 서명하지 않은 학부모 명단, 전체 링크 만들기, QR 인쇄, 기간 지난 링크 정리 ----
async function acSendLink(no, role) {
  if (!isTeacher) return;
  const s = roster.find((x) => String(x.no) === String(no));
  const token = await openOrCreateLink(no, role);
  if (!token) return;
  await shareLink(signLinkUrl(token),
    `[우리 반] ${acLabel()} · ${no}번 ${s?.name || ""} ${roleLabel(role)} 서명 요청입니다. 링크를 열어 확인하고 이름을 적어 주세요.`);
}

// 출결이 저장된 학생 중 열린 학부모 링크가 없는 학생에게 한꺼번에 링크를 만듦
async function acBulkLinks() {
  if (!isTeacher) return;
  const targets = roster.filter((s) => acMarks[String(s.no)] && !linkIsOpen(acLinks[String(s.no)]?.parent));
  if (!targets.length) { toast("새로 만들 학부모 링크가 없어요"); return; }
  try {
    const batch = fb.fs.writeBatch(fb.db);
    targets.forEach((s) => batch.set(signLinkDoc(randomToken()), attLinkData(s, "parent")));
    await batch.commit();
    toast(`학부모 링크 ${targets.length}개를 만들었습니다 🔗`);
  } catch (e) {
    console.error(e);
    toast("링크를 만들지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
  }
}

// 기간이 지난 링크 중 서명이 없는 것만 지움. 서명이 저장된 링크는 기록으로 남김
async function acCleanExpired() {
  if (!isTeacher) return;
  try {
    const { getDocs, query, collection, where, writeBatch } = fb.fs;
    const snap = await getDocs(query(collection(fb.db, "classboard_signlink"), where("expiresAt", "<", Date.now())));
    const targets = [];
    snap.forEach((d) => {
      const v = d.data();
      if (v.board === BOARD_ID && !v.img) targets.push(d.id);
    });
    if (!targets.length) { toast("지울 기간 지난 링크가 없어요"); return; }
    if (!confirm(`기간이 지난 서명 링크 ${targets.length}개를 지울까요?\n서명이 저장된 링크는 지우지 않아요.`)) return;
    const batch = writeBatch(fb.db);
    targets.forEach((id) => batch.delete(signLinkDoc(id)));
    await batch.commit();
    toast(`기간 지난 링크 ${targets.length}개를 지웠습니다`);
  } catch (e) {
    console.error(e);
    toast("정리하지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
  }
}

async function acPrintQr() {
  if (!isTeacher) return;
  const items = roster
    .filter((s) => acMarks[String(s.no)])
    .map((s) => ({ s, link: acLinks[String(s.no)]?.parent }))
    .filter((x) => linkIsOpen(x.link) && !x.link.img);
  if (!items.length) { toast("먼저 🔗 학부모 링크 전체 만들기를 눌러 주세요 (서명 안 한 학생만 인쇄돼요)"); return; }
  try { await ensureQRLib(); } catch (e) { toast(e.message); return; }
  $("print-area").innerHTML = `<h2>${escapeHtml(acLabel())} · 학부모 서명 QR</h2>
    <p class="muted small">QR을 읽으면 그 학생의 서명 화면이 열립니다. 학생별로 잘라서 해당 가정에 전해 주세요.</p>
    <div class="qr-grid">${items.map((x, i) => `<div class="qr-card"><div id="pqr-${i}"></div><b>${x.s.no}번 ${escapeHtml(x.s.name)}</b></div>`).join("")}</div>`;
  items.forEach((x, i) => new QRCode($(`pqr-${i}`), {
    text: signLinkUrl(x.link.id), width: 130, height: 130, correctLevel: QRCode.CorrectLevel.M,
  }));
  printArea();
}

// 출결 화면 아래: 아직 서명하지 않은 학부모 명단과 한꺼번에 처리하는 버튼
function renderAttExtra() {
  const on = isTeacher && roster.length > 0;
  const report = $("ac-report");
  if (report) report.classList.toggle("hidden", !on);
  const box = $("ac-extra");
  if (!box) return;
  box.classList.toggle("hidden", !on);
  if (!on) { box.innerHTML = ""; return; }
  const saved = roster.filter((s) => acMarks[String(s.no)]);
  const missing = saved.filter((s) => !acLinks[String(s.no)]?.parent?.img);
  const items = missing.map((s) => {
    const no = String(s.no);
    const open = linkIsOpen(acLinks[no]?.parent);
    return `<li><span>${s.no}번 ${escapeHtml(s.name)}</span>
      <span class="ac-badge ${AC_CLASS[acMarks[no]]}">${acMarks[no]}</span>
      <span class="spacer"></span>
      <button class="btn btn-primary btn-sm" data-share="${no}" data-role="parent">📤 ${open ? "다시 보내기" : "링크 만들어 보내기"}</button></li>`;
  }).join("");
  box.innerHTML = `<div class="report-panel">
      <h3>📨 아직 서명하지 않은 학부모 ${missing.length}명 <span class="muted small">(출결 입력 ${saved.length}명 중)</span></h3>
      ${missing.length ? `<ul class="todo-list">${items}</ul>` : `<p class="muted small">모두 서명했어요 ✅</p>`}
      <div class="att-toolbar">
        <button class="btn btn-ghost btn-sm" data-act="bulk">🔗 학부모 링크 전체 만들기</button>
        <button class="btn btn-ghost btn-sm" data-act="qr">🖨️ 학부모 QR 인쇄</button>
        <button class="btn btn-ghost btn-sm" data-act="clean">🧹 기간 지난 링크 정리</button>
      </div>
    </div>`;
}

// ---- 교사: 기간별 기록과 학생별 누계 (내보내기·인쇄) ----
let rpData = null;

function rpMonthRange(base = todayStr()) {
  const [y, m] = base.split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  const last = new Date(y, m, 0).getDate();
  return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(last)}`];
}

const sigState = (v) => (!v ? "링크없음" : v.img ? "서명함" : "대기");
const sigTime = (v) => (v && v.img && v.signedAt ? new Date(v.signedAt).toLocaleString("ko-KR") : "");

// 불러온 문서 목록으로 기간 안의 기록과 학생별 누계를 만듦 (화면과 무관한 계산)
// attDocs: {id, date, period, marks}, linkDocs: 서명 링크 문서, students: 명단
function rpBuild(start, end, attDocs, linkDocs, students) {
  const prefix = `${DOC_PREFIX}check_`;
  const sigs = new Map();
  for (const v of linkDocs) {
    if (v.board !== BOARD_ID || v.kind === "notice" || !v.date) continue;
    const key = `${v.date}|${v.period}|${v.no}|${roleOf(v)}`;
    const prev = sigs.get(key);
    if (!prev || linkRank(v) > linkRank(prev)
      || (linkRank(v) === linkRank(prev) && (v.createdAt || "") > (prev.createdAt || ""))) sigs.set(key, v);
  }
  const rows = [];
  for (const doc of attDocs) {
    if (!String(doc.id).startsWith(prefix) || doc.date < start || doc.date > end) continue;
    for (const [no, st] of Object.entries(doc.marks || {})) {
      if (!AC_STATUSES.includes(st)) continue;
      const base = `${doc.date}|${doc.period}|${no}`;
      const p = sigs.get(`${base}|parent`);
      const s = sigs.get(`${base}|student`);
      rows.push({
        date: doc.date, period: String(doc.period), no: String(no),
        name: students.find((x) => String(x.no) === String(no))?.name || "",
        status: st,
        parent: sigState(p), parentAt: sigTime(p),
        student: sigState(s), studentAt: sigTime(s),
      });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || Number(a.period) - Number(b.period) || Number(a.no) - Number(b.no));
  const totals = [...students].sort((a, b) => a.no - b.no).map((s) => {
    const mine = rows.filter((r) => r.no === String(s.no));
    const count = (st) => mine.filter((r) => r.status === st).length;
    return {
      no: String(s.no), name: s.name,
      absent: count("미인정결석"), late: count("미인정지각"), leave: count("미인정조퇴"), total: mine.length,
    };
  });
  return { start, end, rows, totals };
}

async function rpLoad() {
  if (!isTeacher) return;
  const start = $("rp-start").value;
  const end = $("rp-end").value;
  if (!start || !end || start > end) { toast("기간을 올바르게 골라 주세요"); return; }
  try {
    const { getDocs, query, collection, where } = fb.fs;
    const [att, links] = await Promise.all([
      getDocs(query(collection(fb.db, "classboard_attcheck"), where("date", ">=", start), where("date", "<=", end))),
      getDocs(query(collection(fb.db, "classboard_signlink"), where("date", ">=", start), where("date", "<=", end))),
    ]);
    const attDocs = [];
    att.forEach((d) => attDocs.push({ id: d.id, ...d.data() }));
    const linkDocs = [];
    links.forEach((d) => linkDocs.push({ id: d.id, ...d.data() }));
    rpData = rpBuild(start, end, attDocs, linkDocs, roster);
    rpRender();
  } catch (e) {
    console.error(e);
    toast("기록을 불러오지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
  }
}

function rpTables(data) {
  const totals = `<table class="ac-table rp-table"><thead><tr><th>번호</th><th>이름</th><th>결석</th><th>지각</th><th>조퇴</th><th>합계</th></tr></thead><tbody>${data.totals.map((t) =>
    `<tr><td>${t.no}</td><td>${escapeHtml(t.name)}</td><td>${t.absent}</td><td>${t.late}</td><td>${t.leave}</td><td><b>${t.total}</b></td></tr>`).join("")}</tbody></table>`;
  const detail = data.rows.length
    ? `<table class="ac-table rp-table"><thead><tr><th>날짜</th><th>교시</th><th>번호</th><th>이름</th><th>출결</th><th>학부모 서명</th><th>학생 서명</th></tr></thead><tbody>${data.rows.map((r) =>
      `<tr><td>${r.date}</td><td>${r.period}교시</td><td>${r.no}</td><td>${escapeHtml(r.name)}</td><td>${r.status}</td>`
      + `<td>${r.parent}${r.parentAt ? ` <span class="muted small">${escapeHtml(r.parentAt)}</span>` : ""}</td>`
      + `<td>${r.student}${r.studentAt ? ` <span class="muted small">${escapeHtml(r.studentAt)}</span>` : ""}</td></tr>`).join("")}</tbody></table>`
    : `<p class="muted small">이 기간에 미인정 출결 기록이 없어요.</p>`;
  return { totals, detail };
}

function rpRender() {
  if (!rpData) return;
  const { totals, detail } = rpTables(rpData);
  $("rp-content").innerHTML = `<p class="muted small">${rpData.start} ~ ${rpData.end} · 미인정 기록 ${rpData.rows.length}건</p>
    <h4>학생별 누계</h4>${totals}<h4>기록 목록</h4>${detail}`;
}

// 엑셀에서 한글이 깨지지 않도록 BOM을 붙이고, 쉼표·따옴표가 있어도 깨지지 않게 따옴표로 감쌈
function rpCsv(data) {
  const esc = (x) => `"${String(x ?? "").replace(/"/g, '""')}"`;
  const head = ["날짜", "교시", "번호", "이름", "출결", "학부모 서명", "학부모 서명 시각", "학생 서명", "학생 서명 시각"];
  const lines = [head, ...data.rows.map((r) => [r.date, `${r.period}교시`, r.no, r.name, r.status, r.parent, r.parentAt, r.student, r.studentAt])];
  return "\uFEFF" + lines.map((l) => l.map(esc).join(",")).join("\r\n");
}

function rpDownloadCsv() {
  if (!rpData) { toast("먼저 기간을 불러와 주세요"); return; }
  const blob = new Blob([rpCsv(rpData)], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `출결_${rpData.start}_${rpData.end}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function rpPrint() {
  if (!rpData) { toast("먼저 기간을 불러와 주세요"); return; }
  const { totals, detail } = rpTables(rpData);
  $("print-area").innerHTML = `<h2>출결 기록 ${rpData.start} ~ ${rpData.end}</h2>
    <h3>학생별 누계</h3>${totals}<h3>기록 목록</h3>${detail}`;
  printArea();
}

// ---- 교사: 공지 확인 서명 현황 (학부모 한 명씩 링크 보내기) ----
let cfNotice = null;  // {id, title, deadline}
let cfLinks = {};     // 번호 -> {parent: 링크}
let cfUnsub = null;

function openConfirm(id) {
  if (!isTeacher) return;
  const n = notices.find((x) => x.id === id);
  if (!n) return;
  cfNotice = { id, title: n.title || "", deadline: n.deadline || "" };
  cfLinks = {};
  if (cfUnsub) cfUnsub();
  const { onSnapshot, query, collection, where } = fb.fs;
  cfUnsub = onSnapshot(
    query(collection(fb.db, "classboard_signlink"), where("board", "==", BOARD_ID), where("noticeId", "==", id)),
    (snap) => {
      cfLinks = {};
      snap.forEach((d) => {
        const v = d.data();
        if (roleOf(v) === "parent") keepBest(cfLinks, String(v.no), "parent", { id: d.id, ...v });
      });
      renderConfirm();
    },
    (err) => console.error("확인 서명 불러오기 실패", err));
  $("confirm-modal").classList.remove("hidden");
  renderConfirm();
}

function closeConfirm() {
  $("confirm-modal").classList.add("hidden");
  if (cfUnsub) cfUnsub();
  cfUnsub = null;
  cfNotice = null;
  cfLinks = {};
}

// 공지 확인 링크: 열려 있는 것이 있으면 그 토큰, 없으면 새로 만듦
async function cfLinkId(no) {
  const cur = cfLinks[String(no)]?.parent;
  if (linkIsOpen(cur)) return cur.id;
  const s = roster.find((x) => String(x.no) === String(no));
  if (!s || !cfNotice) return null;
  const token = randomToken();
  try {
    await fb.fs.setDoc(signLinkDoc(token), noticeLinkData(s, cfNotice));
    return token;
  } catch (e) {
    console.error(e);
    toast("링크를 만들지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
    return null;
  }
}

async function cfOpenLink(no) {
  const token = await cfLinkId(no);
  if (!token) return;
  const s = roster.find((x) => String(x.no) === String(no));
  await showLinkModal(token, {
    no, role: "parent",
    title: `✍️ ${no}번 ${s?.name || ""} · 학부모 확인 링크`,
    desc: `이 링크는 ${no}번 학부모님께만 보내 주세요. 링크를 열면 공지를 읽고 이름을 적을 수 있어요.`,
    link: cfLinks[String(no)]?.parent,
  });
}

async function cfSend(no) {
  const token = await cfLinkId(no);
  if (!token || !cfNotice) return;
  const s = roster.find((x) => String(x.no) === String(no));
  await shareLink(signLinkUrl(token),
    `[우리 반] 「${cfNotice.title}」 확인 서명 요청입니다 (${no}번 ${s?.name || ""} 학부모님). 링크를 열어 공지를 읽고 이름을 적어 주세요.`);
}

async function cfUnsign(no) {
  const link = cfLinks[String(no)]?.parent;
  if (!link?.img) return;
  if (!confirm(`${no}번 학부모 확인 서명을 지울까요?\n지운 뒤에는 같은 링크로 다시 서명할 수 있어요.`)) return;
  try {
    await fb.fs.updateDoc(signLinkDoc(link.id), { img: fb.fs.deleteField(), signedAt: fb.fs.deleteField() });
    toast("서명을 지웠습니다");
  } catch (e) {
    console.error(e);
    toast("지우지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
  }
}

// 링크가 없거나 기간이 지난 학생에게 한꺼번에 새 링크를 만듦
async function cfBulk() {
  if (!isTeacher || !cfNotice) return;
  const targets = roster.filter((s) => !linkIsOpen(cfLinks[String(s.no)]?.parent));
  if (!targets.length) { toast("새로 만들 링크가 없어요"); return; }
  try {
    const batch = fb.fs.writeBatch(fb.db);
    targets.forEach((s) => batch.set(signLinkDoc(randomToken()), noticeLinkData(s, cfNotice)));
    await batch.commit();
    toast(`확인 링크 ${targets.length}개를 만들었습니다 🔗`);
  } catch (e) {
    console.error(e);
    toast("링크를 만들지 못했습니다 — 교사 로그인을 확인해 주세요", 4000);
  }
}

// 아직 서명하지 않은 학생의 링크 주소를 한 번에 복사 (번호·이름 포함)
async function cfCopyMissing() {
  const lines = roster
    .filter((s) => !cfLinks[String(s.no)]?.parent?.img && linkIsOpen(cfLinks[String(s.no)]?.parent))
    .map((s) => `${s.no}번 ${s.name}: ${signLinkUrl(cfLinks[String(s.no)].parent.id)}`);
  if (!lines.length) { toast("복사할 미서명 링크가 없어요 (먼저 🔗 확인 링크 전체 만들기)"); return; }
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    toast(`미서명 링크 ${lines.length}개를 복사했습니다 📋`);
  } catch {
    toast("복사가 막혀 있어요 — 화면에서 링크를 하나씩 복사해 주세요", 4000);
  }
}

function renderConfirm() {
  if (!cfNotice || $("confirm-modal").classList.contains("hidden")) return;
  $("cf-title").textContent = `✍️ 확인 서명 · ${cfNotice.title}`;
  const content = $("cf-content");
  if (!roster.length) {
    $("cf-summary").textContent = "";
    content.innerHTML = `<div class="empty-state">등록된 명단이 없습니다.<br/><b>👥 명단 등록</b>을 먼저 해 주세요.</div>`;
    return;
  }
  const signed = roster.filter((s) => cfLinks[String(s.no)]?.parent?.img).length;
  $("cf-summary").textContent = `서명 ${signed}명 / 전체 ${roster.length}명${cfNotice.deadline ? ` · 마감 ${cfNotice.deadline}` : ""}`;
  const rows = roster.map((s) => {
    const no = String(s.no);
    const link = cfLinks[no]?.parent;
    let state;
    if (link?.img) {
      state = `<img class="ac-sig" src="${escapeHtml(link.img)}" alt="학부모 확인 서명" /> `
        + `<button class="btn btn-ghost btn-sm" data-cf-unsign="${no}">지우기</button>`;
    } else {
      const label = linkIsOpen(link) ? "링크 보기" : link ? "새 링크 만들기" : "링크 만들기";
      state = `<button class="btn btn-primary btn-sm" data-cf-link="${no}">🔗 ${label}</button> `
        + `<button class="btn btn-ghost btn-sm" data-cf-send="${no}">📤 보내기</button>`
        + (linkIsOpen(link) ? ` <span class="muted small">서명 대기</span>` : "");
    }
    return `<tr><td>${s.no}</td><td>${escapeHtml(s.name)}</td><td>${state}</td></tr>`;
  }).join("");
  content.innerHTML = `<div class="ac-wrap"><table class="ac-table">
      <thead><tr><th>번호</th><th>이름</th><th>학부모 확인</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
}

// ---- 서명 링크 창 (출결·공지 공통) ----
async function showLinkModal(token, { no, role, title, desc, link }) {
  linkModal = { token, no: String(no), role };
  $("signlink-title").textContent = title;
  $("signlink-desc").textContent = desc;
  $("signlink-meta").textContent = linkMetaText(link);
  $("signlink-url").value = signLinkUrl(token);
  $("signlink-qr").innerHTML = "";
  $("signlink-revoke").classList.toggle("hidden", !!link?.img);
  $("signlink-modal").classList.remove("hidden");
  try { await ensureQRLib(); } catch (e) { toast(e.message); return; }
  new QRCode($("signlink-qr"), { text: signLinkUrl(token), width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M });
}

async function openLinkModal(no, token, role = "parent") {
  const s = roster.find((x) => String(x.no) === String(no));
  const desc = role === "student"
    ? "이 링크는 그 학생 본인에게만 보내 주세요. 링크를 연 학생은 자기 출결 상태와 서명만 볼 수 있어요."
    : "이 링크는 그 학생의 학부모님께만 보내 주세요. 링크를 연 분은 자녀의 출결 기록과 서명만 볼 수 있어요.";
  await showLinkModal(token, {
    no, role,
    title: `✍️ ${no}번 ${s?.name || ""} · ${roleLabel(role)} 서명 링크 · ${acLabel()}`,
    desc,
    link: acLinks[String(no)]?.[role],
  });
}

// ---- 서명 링크로 들어온 화면: 출결 서명과 공지 확인 서명 ----
function renderSignLink() {
  const info = $("sl-info");
  const msg = $("sl-msg");
  const area = $("sl-sign-area");
  const done = $("sl-signed");
  const show = (el, on) => el.classList.toggle("hidden", !on);
  const stop = (text) => {
    info.innerHTML = "";
    msg.innerHTML = text;
    show(msg, true); show(area, false); show(done, false);
  };
  if (!slLoaded) { stop("불러오는 중…"); return; }
  if (!slData) { stop(slErr || "이 서명 링크를 찾을 수 없어요.<br/>선생님께 새 링크를 받아 주세요."); return; }
  if (!linkIsOpen(slData)) { stop("이 서명 링크는 기간이 지났어요.<br/>선생님께 새 링크를 받아 주세요."); return; }
  const d = slData;
  const role = roleOf(d);
  if (d.kind === "notice") {
    info.innerHTML = `<div class="sl-title">📢 ${escapeHtml(d.title || "공지")}</div>
      <div class="sl-student">${escapeHtml(String(d.no))}번 ${escapeHtml(d.name || "")}</div>
      <div class="sl-role">${roleLabel(role)} 확인 서명${d.deadline ? ` · 마감 ${escapeHtml(d.deadline)}` : ""}</div>`;
    $("sl-sign-desc").textContent = "공지 내용을 확인하셨다면 손가락이나 마우스로 이름을 적어 주세요. 저장한 서명은 선생님 화면에 남습니다.";
  } else {
    const status = AC_STATUSES.includes(d.status) ? d.status : "";
    info.innerHTML = `<div class="sl-title">${escapeHtml(dayLabel(d.date, d.period))}</div>
      <div class="sl-student">${escapeHtml(String(d.no))}번 ${escapeHtml(d.name || "")}</div>
      <div class="sl-role">${roleLabel(role)} 서명</div>
      ${status ? `<span class="ac-badge ${AC_CLASS[status]}">${status}</span>` : ""}`;
    if (!status) {
      msg.textContent = "이 날짜·교시에는 미인정 출결 기록이 없어요. 서명하지 않으셔도 됩니다.";
      show(msg, true); show(area, false); show(done, false);
      return;
    }
    $("sl-sign-desc").textContent = "확인하셨다면 손가락이나 마우스로 이름을 적어 주세요. 저장한 서명은 선생님 화면에 남습니다.";
  }
  if (d.img) {
    $("sl-sig-img").src = d.img;
    show(msg, false); show(area, false); show(done, true);
  } else {
    show(msg, false); show(area, true); show(done, false);
  }
}

function bindAttCheck() {
  $("ac-date").addEventListener("change", (e) => {
    acDate = e.target.value || todayStr();
    acResetDraft();
    subscribeAttCheck();
  });
  $("ac-period").addEventListener("change", (e) => {
    acPeriod = e.target.value;
    acResetDraft();
    subscribeAttCheck();
  });
  $("ac-today").addEventListener("click", () => {
    acDate = todayStr();
    acResetDraft();
    subscribeAttCheck();
  });
  $("ac-save").addEventListener("click", acSave);

  const wrap = $("ac-content");
  wrap.addEventListener("change", acOnSelect);
  wrap.addEventListener("click", (e) => {
    const directBtn = e.target.closest("[data-direct]");
    if (directBtn) return acDirectSign(directBtn.dataset.direct);
    const linkBtn = e.target.closest("[data-link]");
    if (linkBtn) return acLinkFor(linkBtn.dataset.link, linkBtn.dataset.role || "parent");
    const unsignBtn = e.target.closest("[data-unsign]");
    if (unsignBtn) acRemoveSign(unsignBtn.dataset.unsign, unsignBtn.dataset.role || "parent");
  });

  $("ac-extra").addEventListener("click", (e) => {
    const share = e.target.closest("[data-share]");
    if (share) return acSendLink(share.dataset.share, share.dataset.role || "parent");
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "bulk") acBulkLinks();
    else if (act === "qr") acPrintQr();
    else if (act === "clean") acCleanExpired();
  });

  const [from, to] = rpMonthRange();
  $("rp-start").value = from;
  $("rp-end").value = to;
  $("rp-month").addEventListener("click", () => {
    [$("rp-start").value, $("rp-end").value] = rpMonthRange();
  });
  $("rp-load").addEventListener("click", rpLoad);
  $("rp-csv").addEventListener("click", rpDownloadCsv);
  $("rp-print").addEventListener("click", rpPrint);

  $("cf-content").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.cfLink) return cfOpenLink(b.dataset.cfLink);
    if (b.dataset.cfSend) return cfSend(b.dataset.cfSend);
    if (b.dataset.cfUnsign) cfUnsign(b.dataset.cfUnsign);
  });
  $("cf-bulk").addEventListener("click", cfBulk);
  $("cf-copy").addEventListener("click", cfCopyMissing);
  $("cf-close").addEventListener("click", closeConfirm);
  $("confirm-modal").addEventListener("click", (e) => {
    if (e.target === $("confirm-modal")) closeConfirm();
  });

  $("signlink-close").addEventListener("click", closeLinkModal);
  $("signlink-copy").addEventListener("click", copySignLink);
  $("signlink-revoke").addEventListener("click", revokeSignLink);
  $("signlink-modal").addEventListener("click", (e) => {
    if (e.target === $("signlink-modal")) closeLinkModal();
  });

  bindSignPad();
  dsPad = attachPad($("ds-canvas"), () => { dsInk = true; });
  $("ds-clear").addEventListener("click", () => { dsPad.clear(); dsInk = false; });
  $("ds-cancel").addEventListener("click", dsClose);
  $("ds-save").addEventListener("click", dsSave);
}

function bindEvents() {
  $("login-btn").addEventListener("click", login);
  $("logout-btn").addEventListener("click", () => fb?.authMod.signOut(fb.auth));

  // 공지
  $("notice-add-btn").addEventListener("click", () => openNoticeModal());
  $("nt-save").addEventListener("click", saveNotice);
  $("nt-cancel").addEventListener("click", () => $("notice-modal").classList.add("hidden"));
  $("nt-delete").addEventListener("click", deleteNotice);
  $("notice-modal").addEventListener("click", (e) => {
    if (e.target === $("notice-modal")) $("notice-modal").classList.add("hidden");
  });

  // 출결
  $("att-prev").addEventListener("click", () => shiftAttDate(-1));
  $("att-next").addEventListener("click", () => shiftAttDate(1));
  $("att-today").addEventListener("click", () => { attDate = todayStr(); renderAttendance(); });
  $("att-date").addEventListener("change", (e) => { if (e.target.value) { attDate = e.target.value; renderAttendance(); } });
  $("att-class").addEventListener("change", renderAttendance);

  // 시간표
  $("tt-grade").addEventListener("change", () => { fillTtClasses(); renderTimetable(); });
  $("tt-class").addEventListener("change", renderTimetable);
  $("tt-week").addEventListener("change", (e) => loadTimetableWeek(e.target.value));

  // 일정
  $("cal-prev").addEventListener("click", () => shiftCalMonth(-1));
  $("cal-next").addEventListener("click", () => shiftCalMonth(1));
  $("cal-today").addEventListener("click", loadCalendar);

  // 학급 일정 (교사 전용)
  $("event-add-btn").addEventListener("click", () => openEventModal());
  $("cal-grid").addEventListener("click", (e) => {
    const chip = e.target.closest(".cal-ev.cls");
    if (chip && isTeacher) openEventModal(chip.dataset.evid);
  });
  $("ev-save").addEventListener("click", saveClassEvent);
  $("ev-cancel").addEventListener("click", () => $("event-modal").classList.add("hidden"));
  $("ev-delete").addEventListener("click", deleteClassEvent);
  $("event-modal").addEventListener("click", (e) => {
    if (e.target === $("event-modal")) $("event-modal").classList.add("hidden");
  });

  // 급식
  $("meal-prev").addEventListener("click", () => { mealWeekOffset--; loadMeals(); });
  $("meal-next").addEventListener("click", () => { mealWeekOffset++; loadMeals(); });
  $("meal-today").addEventListener("click", () => { mealWeekOffset = 0; loadMeals(); });

  // 명렬표
  $("roster-edit-btn").addEventListener("click", openRosterModal);
  $("roster-file").addEventListener("change", (e) => {
    if (e.target.files?.[0]) importRosterFile(e.target.files[0]);
  });
  $("roster-save").addEventListener("click", saveRoster);
  $("roster-cancel").addEventListener("click", () => $("roster-modal").classList.add("hidden"));
  $("roster-modal").addEventListener("click", (e) => {
    if (e.target === $("roster-modal")) $("roster-modal").classList.add("hidden");
  });
  $("check-add-btn").addEventListener("click", () => openChecklistModal());

  // 학생용 학급 링크 (교사)
  $("classlink-btn-roster").addEventListener("click", openClassLinkModal);
  $("classlink-btn-att").addEventListener("click", openClassLinkModal);
  $("classlink-copy").addEventListener("click", copyClassLink);
  $("classlink-rotate").addEventListener("click", rotateClassKey);
  $("classlink-close").addEventListener("click", () => $("classlink-modal").classList.add("hidden"));
  $("classlink-modal").addEventListener("click", (e) => {
    if (e.target === $("classlink-modal")) $("classlink-modal").classList.add("hidden");
  });
  $("ci-save").addEventListener("click", saveChecklistItem);
  $("ci-cancel").addEventListener("click", () => $("checkitem-modal").classList.add("hidden"));
  $("ci-delete").addEventListener("click", deleteChecklistItem);
  $("checkitem-modal").addEventListener("click", (e) => {
    if (e.target === $("checkitem-modal")) $("checkitem-modal").classList.add("hidden");
  });

  // 설문조사
  $("survey-add-btn").addEventListener("click", openSurveyModal);
  $("sv-add-q").addEventListener("click", () => {
    svDraft.push({ q: "", type: "choice", optionsRaw: "" });
    renderSvDraft();
  });
  $("sv-save").addEventListener("click", saveSurvey);
  $("sv-cancel").addEventListener("click", () => $("survey-modal").classList.add("hidden"));
  $("survey-modal").addEventListener("click", (e) => {
    if (e.target === $("survey-modal")) $("survey-modal").classList.add("hidden");
  });

  // 도구
  document.querySelectorAll(".tool-tab").forEach((t) =>
    t.addEventListener("click", () => showTool(t.dataset.tool)));
  // 뽑기
  $("pick-btn").addEventListener("click", doPick);
  $("pick-reset").addEventListener("click", () => { pickedSet.clear(); renderPickHistory(); $("pick-result").textContent = "🎯"; $("pick-sub").textContent = "아래 [뽑기] 버튼을 누르세요"; });
  // 모둠
  $("group-mode").addEventListener("change", syncGroupLabel);
  $("group-make").addEventListener("click", makeGroups);
  // 주사위
  $("dice-roll").addEventListener("click", rollDice);
  // 룰렛
  $("rou-spin").addEventListener("click", spinRoulette);
  $("rou-items").addEventListener("change", () => drawRoulette(rouItems(), rouAngle));
  // 대진표
  $("br-make").addEventListener("click", () => makeBracket(false));
  $("br-shuffle").addEventListener("click", () => makeBracket(true));
  $("br-roster").addEventListener("click", () => {
    if (!roster.length) { toast("명렬표에 등록된 명단이 없습니다"); return; }
    $("br-teams").value = roster.map((s) => s.name).join("\n");
    toast(`명단 ${roster.length}명을 불러왔습니다`);
  });
  // 종소리
  document.querySelectorAll("[data-bell]").forEach((b) =>
    b.addEventListener("click", () => playBell(b.dataset.bell)));
  // 소음측정기
  $("noise-toggle").addEventListener("click", noiseToggle);
  // QR
  $("qr-make").addEventListener("click", makeQR);
  $("qr-board").addEventListener("click", () => {
    $("qr-text").value = new URL("./", location.href).href;
    makeQR();
  });
  // 점수판
  $("score-add-btn").addEventListener("click", addScoreTeam);
  $("score-name").addEventListener("keydown", (e) => { if (e.key === "Enter") addScoreTeam(); });
  // 계산기
  document.querySelectorAll(".calc-btn").forEach((b) =>
    b.addEventListener("click", () => calcPress(b.dataset.key)));
  $("sw-start").addEventListener("click", swToggle);
  $("sw-lap").addEventListener("click", swLap);
  $("sw-reset").addEventListener("click", swReset);
  $("timer-start").addEventListener("click", tmToggle);
  $("timer-reset").addEventListener("click", tmReset);
  $("timer-min").addEventListener("change", () => { if (!tmTimer) tmReset(); });
  $("timer-sec").addEventListener("change", () => { if (!tmTimer) tmReset(); });
  $("dday-add").addEventListener("click", addDday);
  $("dday-title").addEventListener("keydown", (e) => { if (e.key === "Enter") addDday(); });

  // 익명 우체통
  $("secret-text").addEventListener("input", (e) => {
    $("secret-count").textContent = `${e.target.value.length} / 1000`;
    $("secret-done").classList.add("hidden");
  });
  $("secret-send-btn").addEventListener("click", sendSecret);
  $("secret-again-btn").addEventListener("click", () => {
    $("secret-done").classList.add("hidden");
    $("secret-text").focus();
  });
}

async function main() {
  $("brand-name").textContent = "학급 게시판";
  $("mail-link").href = `mailto:${TEACHER_EMAIL}`;
  $("mail-text").textContent = TEACHER_EMAIL;
  captureClassKeyFromUrl();
  // 학부모 서명 링크(#sign=토큰)로 들어오면 그 학생 한 줄만 보이는 화면으로 바꿈
  const signMode = captureSignTokenFromUrl();
  if (signMode) {
    document.body.classList.add("signlink-mode");
    $("view-signlink").classList.remove("hidden");
  }
  // 게시판을 열어 둔 채 학급 링크를 다시 누른 경우(주소의 # 부분만 바뀜)
  window.addEventListener("hashchange", () => {
    if (captureClassKeyFromUrl() && fb) subscribeClassData();
  });
  initTheme();
  initTabs();
  bindEvents();
  bindAttCheck();
  // 오프라인 준비: 화면 파일을 저장해 두고, 인터넷이 끊겨도 저장된 공지·시간표를 읽을 수 있게 함
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("오프라인 준비를 하지 못했습니다", e));
  }
  window.addEventListener("offline", () => toast("인터넷이 끊겼어요 — 저장해 둔 내용을 보여 드려요", 4000));
  window.addEventListener("online", () => toast("인터넷에 다시 연결되었어요 ✅"));
  await loadCalendarData();   // 출결 화면의 휴일 표시에도 사용
  renderAttendance();
  try {
    await initFirebase();
  } catch (e) {
    console.error("Firebase 초기화 실패", e);
    toast("서버 연결에 실패했습니다", 5000);
  }
  if (signMode) subscribeSignLink();
}
main();
