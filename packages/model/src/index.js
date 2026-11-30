import completions from "./completions.js";

// #doc:ctor
function Model(fields) {
    this.model = fields.model;
    this.apiKey = fields.apiKey;
    this.baseURL = fields.baseURL;

    // 可选请求参数：显式传入才写进请求体，保持旧行为不变
    this.temperature = fields.temperature;
    this.topP = fields.topP;
    this.maxTokens = fields.maxTokens;
    this.timeout = fields.timeout;
// #end
}

Model.prototype.completions = completions;

export { Model };
