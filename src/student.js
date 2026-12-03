import { Composer, InlineKeyboard } from 'grammy';
import {
  availableTests, checkAttempt, expiredAttempts, finishAttempt, finishedAttempt, getQuestion,
  moveTo, one, query, saveAnswer, setAttemptMessage, setState, startAttempt, wrongAnswers,
} from './db.js';
import { isAdminId } from './config.js';
import { WAITING_TEXT, createTeacherRequest, notifyAdmins } from './requests.js';
import {
  MENU, ack, clean, cut, formatDate, formatDuration, pagedKeyboard, percent, show, studentMenu,
} from './ui.js';

export const student = new Composer();

const LETTERS = 'ABCDEF';
const isRegistered = (user) => Boolean(user.full_name && user.group_id);

// Talabaning bosh sahifasi: ro'yxatdan o'tish yoki testlar ro'yxati
export async function studentHome(ctx) {
  if (!ctx.user.full_name) {
    await setState(ctx, 'reg:name');
    await ctx.reply('Assalomu alaykum! Ism va familiyangizni yozing.\nMasalan: Aliyev Vali', {
      reply_markup: { remove_keyboard: true },
    });
    return;
  }
  if (!ctx.user.group_id) {
    await askRole(ctx);
    return;
  }
  await showTests(ctx);
}

// Guruhi yo'q foydalanuvchi: rol tanlaydi. So'rovi rad etilgan bo'lsa, faqat talaba bo'la oladi.
async function askRole(ctx) {
  if (ctx.user.teacher_request === 'rejected') {
    await show(
      ctx,
      "O'qituvchi bo'lish so'rovingiz rad etilgan yoki rolingiz bekor qilingan.\n" +
        "Talaba sifatida ro'yxatdan o'tishingiz mumkin.",
      new InlineKeyboard().text("Talaba sifatida ro'yxatdan o'tish", 's:role:student'),
    );
    return;
  }
  const keyboard = new InlineKeyboard()
    .text('Talabaman', 's:role:student')
    .text("O'qituvchiman", 's:role:teacher');
  await show(ctx, 'Siz kimsiz?', keyboard);
}

async function askGroup(ctx, page) {
  const groups = await query('SELECT id, name FROM groups ORDER BY name');
  if (groups.length === 0) {
    await show(ctx, "Hali guruhlar qo'shilmagan. Birozdan keyin /start bosing.");
    return;
  }
  const keyboard = pagedKeyboard(groups, {
    page,
    perPage: 20,
    columns: 2,
    label: (g) => g.name,
    data: (g) => `s:grp:${g.id}`,
    pageData: (p) => `s:gp:${p}`,
  });
  await show(ctx, 'Guruhingizni tanlang:', keyboard);
}

async function showTests(ctx) {
  const tests = await availableTests(ctx.user);
  if (tests.length === 0) {
    await ctx.reply("Hozircha siz uchun faol test yo'q.", { reply_markup: studentMenu });
    return;
  }
  const keyboard = new InlineKeyboard();
  for (const test of tests.slice(0, 30)) {
    const mark = test.started ? '▶️ Davom ettirish: ' : '';
    keyboard.text(`${mark}${test.subject} — ${test.title}`.slice(0, 60), `s:test:${test.id}`).row();
  }
  await ctx.reply('Faol testlar:', { reply_markup: keyboard });
}

const resultText = (result) =>
  `✅ Test yakunlandi\n${result.subject} — ${result.title}\n` +
  (result.max_attempts > 1 ? `Urinish: ${result.attempt_no} / ${result.max_attempts}\n` : '') +
  `\nTo'g'ri javoblar: ${result.correct} / ${result.total}\n` +
  `Natija: ${percent(result.correct, result.total)}%`;

// Xato va javobsiz savollar to'g'ri variant bilan yuboriladi (Telegram 4096 belgi chegarasi uchun bo'laklarga)
async function sendReview(api, chatId, attemptId) {
  const wrong = await wrongAnswers(attemptId);
  if (wrong.length === 0) {
    await api.sendMessage(chatId, "🎉 Barcha javoblaringiz to'g'ri.");
    return;
  }
  const option = (row, original) => `${LETTERS[row.option_order.indexOf(original)]}) ${cut(row.options[original], 300)}`;
  const entries = wrong.map((row) =>
    `${row.position}. ${cut(row.text, 600)}\n` +
    (row.chosen === null ? '❌ Javob berilmagan\n' : `❌ Sizning javobingiz: ${option(row, row.chosen)}\n`) +
    `✅ To'g'ri javob: ${option(row, row.correct)}`);

  const chunks = [];
  let current = `Xato va javobsiz savollar: ${wrong.length} ta`;
  for (const entry of entries) {
    if (`${current}\n\n${entry}`.length > 3800) {
      chunks.push(current);
      current = entry;
    } else {
      current += `\n\n${entry}`;
    }
  }
  chunks.push(current);
  for (const chunk of chunks) await api.sendMessage(chatId, chunk);
}

// Natijani ko'rsatadi. Tahlil (to'g'ri variantlar) faqat urinish aynan hozir yopilganda yuboriladi.
async function showResult(ctx, attemptId, closedNow) {
  const result = await finishedAttempt(attemptId, ctx.from.id);
  if (!result) return;
  await show(ctx, resultText(result));
  if (!closedNow) return;
  try {
    await sendReview(ctx.api, ctx.from.id, attemptId);
  } catch (error) {
    console.error(`Tahlilni yuborib bo'lmadi (${ctx.from.id}):`, error.message);
  }
}

// Savolni ko'rsatadi (position bo'sh bo'lsa, oxirgi ko'rilgan savol).
// Vaqt tugagan bo'lsa, urinishni yopib natijani chiqaradi.
async function showQuestion(ctx, attemptId, position) {
  const question = await getQuestion(attemptId, ctx.from.id, position);

  if (!question || question.seconds_left <= 0) {
    const closedNow = await finishAttempt(attemptId);
    await showResult(ctx, attemptId, closedNow);
    return;
  }

  const lines = question.option_order.map((original, i) => `${LETTERS[i]}) ${question.options[original]}`);
  const text =
    `Savol ${question.position} / ${question.total}   (javob berilgan: ${question.answered})\n` +
    `⏳ Qolgan vaqt: ${formatDuration(question.seconds_left)}\n\n` +
    `${question.text}\n\n${lines.join('\n')}`;

  // Tanlangan variant ✅ bilan belgilanadi
  const picked = question.chosen === null ? -1 : question.option_order.indexOf(question.chosen);
  const keyboard = new InlineKeyboard();
  question.option_order.forEach((_, i) => {
    keyboard.text(`${i === picked ? '✅ ' : ''}${LETTERS[i]}`, `q:${attemptId}:${question.position}:${i}`);
  });
  keyboard.row();
  if (question.position > 1) keyboard.text('⬅️ Orqaga', `n:${attemptId}:${question.position - 1}`);
  if (question.position < question.total) keyboard.text('Keyingi ➡️', `n:${attemptId}:${question.position + 1}`);
  keyboard.row().text('🏁 Yakunlash', `f:${attemptId}`);

  const messageId = await show(ctx, text, keyboard);
  await setAttemptMessage(attemptId, messageId);
}

// Vaqti tugagan urinishlarni yopadi va talabaga natijani yuboradi (taymer chaqiradi)
export async function closeExpired(api) {
  const closed = [];
  // Avval hammasi bazada yopiladi, keyin xabarlar yuboriladi
  for (const attempt of await expiredAttempts()) {
    if (await finishAttempt(attempt.id)) closed.push(attempt);
  }

  for (const attempt of closed) {
    if (attempt.is_blocked && !isAdminId(attempt.user_id)) continue;
    try {
      const result = await finishedAttempt(attempt.id, attempt.user_id);
      if (!result) continue;
      const text = `⏰ Test vaqti tugadi.\n\n${resultText(result)}`;
      try {
        if (!result.message_id) throw new Error('xabar yo\'q');
        await api.editMessageText(attempt.user_id, Number(result.message_id), text);
      } catch {
        await api.sendMessage(attempt.user_id, text);
      }
      await sendReview(api, attempt.user_id, attempt.id);
    } catch (error) {
      console.error(`Natijani yuborib bo'lmadi (${attempt.user_id}):`, error.message);
    }
  }
}

// ---------- Ro'yxatdan o'tish ----------

student.on('message:text', async (ctx, next) => {
  if (ctx.user.state !== 'reg:name') return next();

  const name = clean(ctx.message.text);
  const valid = name.length <= 100 && /^[\p{L}'.-]+( [\p{L}'.-]+)+$/u.test(name);
  if (!valid) {
    await ctx.reply('Ism va familiyani harflar bilan, orasida bo\'sh joy qoldirib yozing.\nMasalan: Aliyev Vali');
    return;
  }
  await query('UPDATE users SET full_name = $2 WHERE id = $1', [ctx.from.id, name]);
  ctx.user.full_name = name;
  await setState(ctx, null);
  await studentHome(ctx);
});

// Rol tanlash faqat ism kiritgan va hali guruh tanlamagan foydalanuvchi uchun
const canChooseRole = (user) => Boolean(user.full_name && !user.group_id);

student.callbackQuery('s:role:student', async (ctx) => {
  if (!canChooseRole(ctx.user)) return ack(ctx, 'Bu tugma eskirgan.');
  await ack(ctx);
  await askGroup(ctx, 0);
});

student.callbackQuery('s:role:teacher', async (ctx) => {
  // Barcha shartlar bazada tekshiriladi: ikki marta bosilsa ham bitta so'rov yaratiladi
  const request = await createTeacherRequest(ctx.from.id);
  if (!request) return ack(ctx, "So'rov yuborib bo'lmaydi.", true);
  await ack(ctx);
  await show(ctx, WAITING_TEXT);
  await notifyAdmins(ctx.api, request);
});

student.callbackQuery(/^s:gp:(\d+)$/, async (ctx) => {
  await ack(ctx);
  if (ctx.user.full_name && !ctx.user.group_id) await askGroup(ctx, Number(ctx.match[1]));
});

student.callbackQuery(/^s:grp:(\d+)$/, async (ctx) => {
  // Guruh faqat bir marta tanlanadi
  if (!ctx.user.full_name || ctx.user.group_id) return ack(ctx, 'Bu tugma eskirgan.');

  const group = await one(
    `UPDATE users u SET group_id = g.id FROM groups g
     WHERE u.id = $1 AND g.id = $2 AND u.group_id IS NULL
     RETURNING g.id, g.name`,
    [ctx.from.id, ctx.match[1]],
  );
  if (!group) {
    await ack(ctx, 'Guruh topilmadi.', true);
    return askGroup(ctx, 0);
  }
  await ack(ctx);
  ctx.user.group_id = group.id;
  await show(ctx, `✅ Ro'yxatdan o'tdingiz.\n${ctx.user.full_name}\nGuruh: ${group.name}`);
  await showTests(ctx);
});

// ---------- Test ishlash ----------

student.hears(MENU.studentTests, studentHome);

student.callbackQuery(/^s:test:(\d+)$/, async (ctx) => {
  if (!isRegistered(ctx.user)) return ack(ctx, "Avval ro'yxatdan o'ting: /start", true);

  const tests = await availableTests(ctx.user);
  const test = tests.find((t) => t.id === Number(ctx.match[1]));
  if (!test) return ack(ctx, "Bu test siz uchun hozir mavjud emas yoki uni ishlab bo'lgansiz.", true);
  await ack(ctx);

  const text =
    `${test.subject}\n${test.title}\n\n` +
    `Savollar soni: ${test.question_count}\n` +
    `Ajratilgan vaqt: ${test.duration_min} daqiqa\n` +
    `Urinish: ${test.used + 1} / ${test.max_attempts}\n` +
    `${test.ends_at ? `Test yopilishi: ${formatDate(test.ends_at)}` : '♾ Test doim faol'}\n\n` +
    (test.started
      ? 'Siz bu testni boshlagansiz. Vaqt davom etmoqda.'
      : "Savollar orasida ⬅️ Orqaga va Keyingi ➡️ tugmalari bilan yurib, javobni o'zgartirishingiz mumkin. " +
        "Test «🏁 Yakunlash» bosilganda yoki vaqt tugaganda yopiladi.");
  const keyboard = new InlineKeyboard().text(
    test.started ? '▶️ Davom ettirish' : '▶️ Boshlash',
    `s:go:${test.id}`,
  );
  await show(ctx, text, keyboard);
});

student.callbackQuery(/^s:go:(\d+)$/, async (ctx) => {
  if (!isRegistered(ctx.user)) return ack(ctx, "Avval ro'yxatdan o'ting: /start", true);

  const attemptId = await startAttempt(Number(ctx.match[1]), ctx.user);
  if (!attemptId) return ack(ctx, 'Bu test hozir mavjud emas yoki urinishlaringiz tugagan.', true);
  await ack(ctx);
  await showQuestion(ctx, attemptId);
});

// Test ishlash tugmalari (javob, orqaga/keyingi, yakunlash): har birida urinish, egasi va xabar tekshiriladi
const STALE = `Bu tugma eskirgan. Davom etish uchun «${MENU.studentTests}» tugmasini bosing.`;

// Davom etish mumkin bo'lsa true. Aks holda foydalanuvchiga javob beradi.
async function allowed(ctx, status, attemptId) {
  if (status === 'ok') return true;
  if (status === 'notfound') await ack(ctx, 'Test topilmadi.', true);
  else if (status === 'stale') await ack(ctx, STALE, true);
  else {
    // Test yakunlangan yoki vaqt tugagan: natija ko'rsatiladi
    await ack(ctx, 'Test yakunlangan.');
    await showQuestion(ctx, attemptId);
  }
  return false;
}

const messageOf = (ctx) => ctx.callbackQuery.message?.message_id;

student.callbackQuery(/^q:(\d+):(\d+):([0-5])$/, async (ctx) => {
  const [, attemptId, position, choice] = ctx.match.map(Number);
  const status = await saveAnswer({
    attemptId, position, choice, userId: ctx.from.id, messageId: messageOf(ctx),
  });
  if (!(await allowed(ctx, status, attemptId))) return;
  await ack(ctx);
  await showQuestion(ctx, attemptId, position);
});

student.callbackQuery(/^n:(\d+):(\d+)$/, async (ctx) => {
  const [, attemptId, position] = ctx.match.map(Number);
  const status = await moveTo({ attemptId, position, userId: ctx.from.id, messageId: messageOf(ctx) });
  if (!(await allowed(ctx, status, attemptId))) return;
  await ack(ctx);
  await showQuestion(ctx, attemptId, position);
});

// Yakunlashdan oldin tasdiq so'raladi
student.callbackQuery(/^f:(\d+)$/, async (ctx) => {
  const attemptId = Number(ctx.match[1]);
  const status = await checkAttempt({ attemptId, userId: ctx.from.id, messageId: messageOf(ctx) });
  if (!(await allowed(ctx, status, attemptId))) return;

  const question = await getQuestion(attemptId, ctx.from.id);
  if (!question || question.seconds_left <= 0) return showQuestion(ctx, attemptId);
  await ack(ctx);

  const empty = question.total - question.answered;
  const text =
    `Testni yakunlaysizmi?\nJavob berilgan: ${question.answered} / ${question.total}` +
    (empty > 0 ? `\n⚠️ Javobsiz savollar: ${empty} (ular xato hisoblanadi)` : '');
  const keyboard = new InlineKeyboard()
    .text('✅ Yakunlash', `f:${attemptId}:1`).row()
    .text('↩️ Testga qaytish', `n:${attemptId}:${question.position}`);
  await show(ctx, text, keyboard);
});

student.callbackQuery(/^f:(\d+):1$/, async (ctx) => {
  const attemptId = Number(ctx.match[1]);
  const status = await checkAttempt({ attemptId, userId: ctx.from.id, messageId: messageOf(ctx) });
  if (!(await allowed(ctx, status, attemptId))) return;
  await ack(ctx);
  const closedNow = await finishAttempt(attemptId, true);
  await showResult(ctx, attemptId, closedNow);
});
