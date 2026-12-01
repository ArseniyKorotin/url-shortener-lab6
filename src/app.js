require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const YAML = require('yaml');
const swaggerUi = require('swagger-ui-express');
const db = require('./db');
const {
  generateCode,
  isValidCodeFormat,
  isValidHttpUrl,
  formatLink,
} = require('./utils');

const app = express();
const PORT = Number(process.env.PORT) || 8080;

const openapiPath = path.join(__dirname, '..', 'openapi.yaml');
const openapiDocument = YAML.parse(fs.readFileSync(openapiPath, 'utf8'));

app.use(express.json());

// Інтерактивна документація Swagger UI із єдиного джерела правди — openapi.yaml
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDocument));

function sendError(res, status, code, message) {
  return res.status(status).json({
    error: { code, message },
  });
}

function getBaseUrl(req) {
  return `${req.protocol}://${req.get('host')}`;
}

// GET /health
app.get('/health', async (req, res) => {
  try {
    await db.one('SELECT 1 AS ok');
    return res.status(200).json({
      status: 'ok',
      database: 'connected',
    });
  } catch {
    return sendError(res, 503, 'SERVICE_UNAVAILABLE', 'Database connection failed');
  }
});

// POST /api/links — створення короткого посилання
app.post('/api/links', async (req, res, next) => {
  try {
    const { originalUrl, alias } = req.body || {};

    if (!isValidHttpUrl(originalUrl)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Field "originalUrl" is required and must be a valid http or https URL (up to 2048 chars).'
      );
    }

    const baseUrl = getBaseUrl(req);

    // Варіант 1: користувач передав власний alias
    if (alias !== undefined) {
      if (!isValidCodeFormat(alias)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Field "alias" must be 3-32 characters (letters, digits, "_" or "-") and not a reserved word.'
        );
      }

      try {
        const created = await db.one(
          'INSERT INTO links (code, original_url) VALUES ($1, $2) RETURNING *',
          [alias, originalUrl]
        );
        const payload = formatLink(created, baseUrl);
        return res.status(201).location(payload.shortUrl).json(payload);
      } catch (err) {
        if (err.code === '23505') {
          return sendError(res, 409, 'ALIAS_CONFLICT', `Alias "${alias}" is already in use.`);
        }
        throw err;
      }
    }

    // Варіант 2: автоматична генерація коду із захистом від колізій (до 5 спроб)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateCode(6);
      try {
        const created = await db.one(
          'INSERT INTO links (code, original_url) VALUES ($1, $2) RETURNING *',
          [code, originalUrl]
        );
        const payload = formatLink(created, baseUrl);
        return res.status(201).location(payload.shortUrl).json(payload);
      } catch (err) {
        if (err.code !== '23505') throw err;
      }
    }

    return sendError(res, 500, 'CODE_GENERATION_FAILED', 'Could not generate a unique short code.');
  } catch (err) {
    return next(err);
  }
});

// GET /api/links — перелік усіх посилань
app.get('/api/links', async (req, res, next) => {
  try {
    const rows = await db.any('SELECT * FROM links ORDER BY created_at DESC');
    const baseUrl = getBaseUrl(req);
    return res.status(200).json(rows.map((row) => formatLink(row, baseUrl)));
  } catch (err) {
    return next(err);
  }
});

// GET /api/links/:code — інформація про одне посилання
app.get('/api/links/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!isValidCodeFormat(code)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid short code format.');
    }

    const row = await db.oneOrNone('SELECT * FROM links WHERE code = $1', [code]);
    if (!row) {
      return sendError(res, 404, 'NOT_FOUND', `Short link "${code}" not found.`);
    }

    return res.status(200).json(formatLink(row, getBaseUrl(req)));
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/links/:code — зміна оригінальної адреси
app.patch('/api/links/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!isValidCodeFormat(code)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid short code format.');
    }

    const { originalUrl } = req.body || {};
    if (!isValidHttpUrl(originalUrl)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Field "originalUrl" is required and must be a valid http or https URL.'
      );
    }

    const updated = await db.oneOrNone(
      'UPDATE links SET original_url = $1 WHERE code = $2 RETURNING *',
      [originalUrl, code]
    );

    if (!updated) {
      return sendError(res, 404, 'NOT_FOUND', `Short link "${code}" not found.`);
    }

    return res.status(200).json(formatLink(updated, getBaseUrl(req)));
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/links/:code — видалення короткого посилання
app.delete('/api/links/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!isValidCodeFormat(code)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid short code format.');
    }

    const deleted = await db.oneOrNone('DELETE FROM links WHERE code = $1 RETURNING id', [code]);
    if (!deleted) {
      return sendError(res, 404, 'NOT_FOUND', `Short link "${code}" not found.`);
    }

    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

// GET /:code — перенаправлення за коротким посиланням + атомарний інкремент лічильника
app.get('/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!isValidCodeFormat(code)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid short code format.');
    }

    const row = await db.oneOrNone(
      'UPDATE links SET clicks = clicks + 1 WHERE code = $1 RETURNING original_url',
      [code]
    );

    if (!row) {
      return sendError(res, 404, 'NOT_FOUND', `Short link "${code}" not found.`);
    }

    return res.redirect(302, row.original_url);
  } catch (err) {
    return next(err);
  }
});

// Обробка некоректного JSON у тілі запиту та непередбачених помилок
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return sendError(res, 400, 'INVALID_JSON', 'Malformed JSON in request body.');
  }
  console.error(err);
  return sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error.');
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Swagger UI available at http://localhost:${PORT}/docs`);
});