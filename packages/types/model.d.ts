/**
 * 模型采样参数，@auipage/model 的构造配置与单次 completions 入参共用。
 */
export interface ModelSamplingParams {
    /** 可选采样温度，不传则不写进请求体 */
    temperature?: number;
    /** 可选 nucleus 采样 top_p */
    topP?: number;
    /** 可选最大输出 token 数 */
    maxTokens?: number;
}

/**
 * 模型服务配置，由 @auipage/model 透传给大模型服务。
 */
export interface ModelConfig extends ModelSamplingParams {
    /** 模型名称，例如 "gpt-4o-mini"、"deepseek-chat" */
    model: string;
    /** 模型服务签发的 API Key */
    apiKey: string;
    /** 模型服务基础地址，请求时拼接 /chat/completions，例如 "https://api.openai.com/v1" */
    baseURL: string;
    /** 可选请求超时（毫秒） */
    timeout?: number;
}
