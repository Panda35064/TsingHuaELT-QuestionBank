#!/usr/bin/env node
/**
 * 将一份或多份脚本导出的整书 JSON 或疑点/错题修复补丁 JSON（patch_<bookId>.json）
 * 合并到 banks/<bookId>.json，自动净化多余字段、拦截脏数据、递增 bankVersion 并更新 index.json。
 *
 * 用法：
 *   node scripts/merge_bank.mjs <file1.json> [file2.json ...] [--version v1.0.0]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateQuestionEntry, sanitizeStoredAnswer } from './validate_bank.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BANKS_DIR = path.join(ROOT, 'banks');
const INDEX_PATH = path.join(ROOT, 'index.json');

const rawArgs = process.argv.slice(2);
let forcedVersion = '';
const files = [];
for (let i = 0; i < rawArgs.length; i++) {
    if (rawArgs[i] === '--version' && rawArgs[i + 1]) {
        forcedVersion = String(rawArgs[++i]).trim();
    } else {
        files.push(rawArgs[i]);
    }
}

if (!files.length) {
    console.error('用法: node scripts/merge_bank.mjs <exported_or_patch.json> [...] [--version v1.0.0]');
    process.exit(1);
}

function nextPatchVersion(ver) {
    const m = String(ver || '').match(/^v(\d+)\.(\d+)\.(\d+)$/);
    if (!m) return 'v1.0.0';
    return `v${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

fs.mkdirSync(BANKS_DIR, { recursive: true });
const today = new Date().toISOString().slice(0, 10);

for (const file of files) {
    const abs = path.resolve(file);
    const incoming = JSON.parse(fs.readFileSync(abs, 'utf8'));
    const bookId = String(incoming.bookId || '').trim();
    if (!bookId || (!incoming.questions && !Array.isArray(incoming.removedQuestionIds))) {
        console.warn(`[跳过] 格式无效: ${file}`);
        continue;
    }

    const isPatch = !!incoming.isPatch;
    const targetPath = path.join(BANKS_DIR, `${bookId}.json`);
    const hadExisting = fs.existsSync(targetPath);
    let existing = {
        schemaVersion: 1,
        bookId,
        bookTitle: '',
        questionBankId: 0,
        bankVersion: '',
        updatedAt: today,
        questionCount: 0,
        questions: {}
    };
    if (hadExisting) {
        try {
            existing = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
        } catch {}
    }

    const mergedQuestions = { ...(existing.questions || {}) };
    let added = 0;
    let updated = 0;
    let removed = 0;
    let rejected = 0;

    // 1. 若补丁包含明确标记删除的脏题 ID，先执行删除
    if (Array.isArray(incoming.removedQuestionIds)) {
        for (const rid of incoming.removedQuestionIds) {
            const k = String(rid);
            if (mergedQuestions[k]) {
                delete mergedQuestions[k];
                removed += 1;
            }
        }
    }

    // 2. 合并题目条目（净化多余 answerStatus 字段 + 校验合法性）
    for (const [qid, rawEntry] of Object.entries(incoming.questions || {})) {
        if (!rawEntry || typeof rawEntry !== 'object') continue;
        const entry = {
            ...rawEntry,
            answer: sanitizeStoredAnswer(rawEntry.type, rawEntry.answer)
        };
        const { errors, isDirty } = validateQuestionEntry(qid, entry);
        if (isDirty) {
            rejected += 1;
            console.warn(`  [拦截脏条目] #${qid}: ${errors.join('; ')}`);
            continue;
        }
        const prev = mergedQuestions[qid];
        // 保护已有实证满分条目不被未实证条目覆盖（但补丁模式 isPatch / corrected 允许显式覆写修复）
        if (prev?.verified && !entry.verified && !isPatch && !entry.corrected) {
            continue;
        }
        if (prev) updated += 1;
        else added += 1;

        mergedQuestions[qid] = {
            type: entry.type || prev?.type || '',
            answer: entry.answer,
            ...(entry.hash ? { hash: entry.hash } : (prev?.hash ? { hash: prev.hash } : {})),
            ...(entry.verified || prev?.verified ? { verified: true } : {}),
            ...(entry.sub ? { sub: true } : {})
        };
    }

    const sortedQuestions = Object.fromEntries(
        Object.entries(mergedQuestions).sort((a, b) => Number(a[0]) - Number(b[0]))
    );

    const bankVersion = forcedVersion
        ? forcedVersion
        : (hadExisting && existing.bankVersion ? nextPatchVersion(existing.bankVersion) : 'v1.0.0');

    const out = {
        schemaVersion: 1,
        bookId,
        bookTitle: incoming.bookTitle || existing.bookTitle || '',
        questionBankId: Number(incoming.questionBankId || existing.questionBankId) || 0,
        bankVersion,
        updatedAt: today,
        questionCount: Object.keys(sortedQuestions).length,
        questions: sortedQuestions
    };

    fs.writeFileSync(targetPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
    console.log(
        `[合并完成] banks/${bookId}.json (${out.bookTitle || bookId}) [${bankVersion}]: ` +
        `新增 ${added} · 更新 ${updated} · 删除 ${removed} · 拦截脏数据 ${rejected} · 总计 ${out.questionCount} 题`
    );
}

// 重建 index.json
const books = {};
for (const name of fs.readdirSync(BANKS_DIR).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
        const data = JSON.parse(fs.readFileSync(path.join(BANKS_DIR, name), 'utf8'));
        const id = String(data.bookId || name.replace(/\.json$/, ''));
        const qList = Object.values(data.questions || {});
        books[id] = {
            bookTitle: data.bookTitle || '',
            questionBankId: Number(data.questionBankId) || 0,
            bankVersion: data.bankVersion || 'v1.0.0',
            questionCount: qList.length,
            verifiedCount: qList.filter((q) => q?.verified).length,
            updatedAt: data.updatedAt || today
        };
    } catch {}
}

fs.writeFileSync(
    INDEX_PATH,
    JSON.stringify({ schemaVersion: 1, updatedAt: today, books }, null, 2) + '\n',
    'utf8'
);
console.log(`[索引已更新] index.json 共收录 ${Object.keys(books).length} 本教程`);
