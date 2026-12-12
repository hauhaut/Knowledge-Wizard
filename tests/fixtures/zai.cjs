// Responses in the shape of the Z.AI coding route. They hold no credentials.
module.exports = {
  // GET /api/coding/paas/v4/models: ids and release dates (created, in seconds), in the order the route lists them
  models: [
    {"id": "glm-4.5", "object": "model", "created": 1753632000, "owned_by": "z-ai"},
    {"id": "glm-4.5-air", "object": "model", "created": 1753632000, "owned_by": "z-ai"},
    {"id": "glm-4.6", "object": "model", "created": 1759276800, "owned_by": "z-ai"},
    {"id": "glm-4.7", "object": "model", "created": 1766332800, "owned_by": "z-ai"},
    {"id": "glm-5", "object": "model", "created": 1770739200, "owned_by": "z-ai"},
    {"id": "glm-5-turbo", "object": "model", "created": 1773504000, "owned_by": "z-ai"},
    {"id": "glm-5.1", "object": "model", "created": 1774620000, "owned_by": "z-ai"},
    {"id": "glm-5.2", "object": "model", "created": 1781625600, "owned_by": "z-ai"},
    {"id": "glm-5.3", "object": "model", "created": 1786636800, "owned_by": "z-ai"},
    {"id": "glm-5.3-flash", "object": "model", "created": 1786636800, "owned_by": "z-ai"},
    {"id": "glm-5.3-flashx", "object": "model", "created": 1786636800, "owned_by": "z-ai"},
    {"id": "glm-5.3-flashx-legal", "object": "model", "created": 1793620800, "owned_by": "z-ai"},
    {"id": "glm-5.4", "object": "model", "created": 1795406400, "owned_by": "z-ai"},
  ],
  // GET /api/monitor/usage/quota/limit
  quota: { code: 200, msg: "Operation successful", data: { limits: [{ type: "TIME_LIMIT", unit: 5, number: 1, usage: 1000, currentValue: 0, remaining: 1000, percentage: 0, nextResetTime: 1798761600000, usageDetails: [{ modelCode: "search-prime", usage: 0 }, { modelCode: "web-reader", usage: 0 }, { modelCode: "zread", usage: 0 }] }, { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 1, nextResetTime: 1796126400000 }], level: "pro" }, success: true },
};
