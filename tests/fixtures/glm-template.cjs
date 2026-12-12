// The chat template of a vLLM server serving GLM-5.3-Flash, as rendered by its POST /tokenize + /detokenize
// for the one-message prompt "hi". Each rule is one line:
//   no kwargs                        [gMASK]<sop><|system|>Reasoning Effort: High<|user|>hi<|assistant|><think>
//   reasoning_effort low / high      same with Low / High
//   reasoning_effort max, medium, any unknown value   same with Max
//   enable_thinking false            [gMASK]<sop><|system|>Reasoning Effort: High<|user|>hi<|assistant|><think></think>
function render(kwargs = {}) {
  const effort = kwargs.reasoning_effort, level = effort === undefined ? "High" : effort === "low" ? "Low" : effort === "high" ? "High" : "Max";
  return `[gMASK]<sop><|system|>Reasoning Effort: ${level}<|user|>hi<|assistant|><think>${kwargs.enable_thinking === false ? "</think>" : ""}`;
}

module.exports = { render };
