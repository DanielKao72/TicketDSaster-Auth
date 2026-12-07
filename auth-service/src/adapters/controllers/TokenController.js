const NoopAuthMetrics = require('../services/NoopAuthMetrics');

// Downstream JWT verification contract (PA-08-T2): POST /auth/validate and
// GET /.well-known/jwks.json.
class TokenController {
  /**
   * @param {object} deps
   * @param {import('../../ports/interfaces').TokenService} deps.tokenService
   * @param {import('../../ports/interfaces').AuthMetrics} [deps.metrics]
   */
  constructor({ tokenService, metrics = new NoopAuthMetrics() }) {
    this.tokenService = tokenService;
    this.metrics = metrics;
  }

  validate = (req, res) => {
    const token =
      req.body?.token || req.headers.authorization?.replace(/^Bearer\s+/, "");

    // Issue #25: how much downstream services rely on this endpoint, and why
    // tokens are rejected. A missing token counts as invalid.
    if (!token) {
      this.metrics.tokenValidated("invalid");
      return res.status(400).json({ error: "Token is required" });
    }

    try {
      const decoded = this.tokenService.verify(token);
      this.metrics.tokenValidated("valid");
      return res.status(200).json({
        valid: true,
        sub: decoded.sub,
        role: decoded.role,
        exp: decoded.exp,
        iat: decoded.iat,
      });
    } catch (error) {
      this.metrics.tokenValidated(error.name === "TokenExpiredError" ? "expired" : "invalid");
      return res.status(401).json({
        valid: false,
        error:
          error.name === "TokenExpiredError"
            ? "Token expired"
            : "Invalid token signature",
      });
    }
  };

  jwks = (req, res) => {
    // Contrato downstream: en MVP-03 la estrategia es simétrica (HMAC-SHA256)
    return res.status(200).json({
      keys: [
        {
          kty: "oct",
          alg: "HS256",
          use: "sig",
          status: "active",
          note: "Symmetric HMAC-SHA256 signature strategy for MVP-03",
        },
      ],
    });
  };
}

module.exports = TokenController;
