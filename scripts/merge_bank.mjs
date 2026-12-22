#!/usr/bin/env node
/**
 * 将一份或多份脚本导出的 <bookId>.json 合并到 banks/<bookId>.json，
 * 自动拦截随机词/脏数据、保护已实证满分条目并同步更新 index.json。
 * 用法：node scripts/merge_bank.mjs <file1.json> [file2.json ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateQuestionEntry } from './validate_bank.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BANKS_DIR = path.join(ROOT, 'banks');
const INDEX_PATH = path.join(ROOT, 'index.json');

const files = process.argv.slice(2);
if (!files.length) {
    console.error('用法: node scripts/merge_bank.mjs <exported1.json> [exported2.json ...]');
    process.exit(1);
}

fs.mkdirSync(BANKS_DIR, { recursive: true });
const today = new Date().toISOString().slice(0, 10);

for (const file of files) {
    const abs = path.resolve(file);
    const incoming = JSON.parse(fs.readFileSync(abs, 'utf8'));
    const bookId = String(incoming.bookId || '').trim();
    if (!bookId || !incoming.questions || typeof incoming.questions !== 'object') {
        console.warn(`[跳过] 格式无效: ${file}`);
        continue;
    }

    const targetPath = path.join(BANKS_DIR, `${bookId}.json`);
    let existing = {
        schemaVersion: 1,
        bookId,
        bookTitle: '',
        questionBankId: 0,
        updatedAt: today,
        questionCount: 0,
        questions: {}
    };
    if (fs.existsSync(targetPath)) {
        try {
            existing = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
        } catch {}
    }

    const mergedQuestions = { ...(existing.questions || {}) };
    let added = 0;
    let updated = 0;
    let rejected = 0;

    for (const [qid, entry] of Object.entries(incoming.questions)) {
        const { errors, isDirty } = validateQuestionEntry(qid, entry);
        if (isDirty) {
            rejected += 1;
            console.warn(`  [拦截脏条目] #${qid}: ${errors.join('; ')}`);
            continue;
        }
        const prev = mergedQuestions[qid];
        // 保护已有实证满分条目，不被未实证条目盲目覆盖
        if (prev?.verified && !entry.verified) {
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

    const out = {
        schemaVersion: 1,
        bookId,
        bookTitle: incoming.bookTitle || existing.bookTitle || '',
        questionBankId: Number(incoming.questionBankId || existing.questionBankId) || 0,
        updatedAt: today,
        questionCount: Object.keys(sortedQuestions).length,
        questions: sortedQuestions
    };

    fs.writeFileSync(targetPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
    console.log(`[合并完成] banks/${bookId}.json (${out.bookTitle || bookId}): 新增 ${added} 题, 更新 ${updated} 题, 拦截脏数据 ${rejected} 题, 总计 ${out.questionCount} 题`);
}

// 重建 index.json
const books = {};
for (const name of fs.readdirSync(BANKS_DIR).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
        const data = JSON.parse(fs.readFileSync(path.join(BANKS_DIR, name), 'utf8'));
        const id = String(data.bookId || name.replace(/\.json$/, ''));
        books[id] = {
            bookTitle: data.bookTitle || '',
            questionBankId: Number(data.questionBankId) || 0,
            questionCount: Object.keys(data.questions || {}).length,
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
