# Adaptive Context Routing for Long-Horizon LLM Agents

## Abstract

Large language model (LLM) agents increasingly operate over multi-turn tool-use trajectories that exceed practical attention budgets. In this paper, we present **ACR (Adaptive Context Routing)**, a lightweight memory controller that dynamically selects which historical observations to retain in active context. Our approach is really good at reducing token overhead while keeping task completion rates high across three long-horizon benchmarks.

## 1. Introduction

Recent agentic systems rely on iterative planning, code execution, and tool invocation over dozens of steps. Naively appending every raw tool output to the prompt causes quadratic attention overhead and degrades reasoning quality due to distractor accumulation. Prior work mitigates this through fixed sliding windows or periodic summarization, yet both strategies discard critical early constraints when tasks span multiple subgoals.

We propose **Adaptive Context Routing (ACR)**, which scores each candidate memory segment by predicted downstream utility and routes high-salience segments into the active prompt while offloading low-salience traces to an external index.

## 2. Methodology

Given a trajectory prefix $H_t = \{m_1, m_2, \dots, m_t\}$ and current subgoal representation $g_t$, ACR computes a salience score $s_i \in [0, 1]$ for each memory segment $m_i$:

$$s_i = \sigma\!\left(\mathbf{w}^\top \left[\phi(m_i);\, \phi(g_t);\, \phi(m_i) \odot \phi(g_t)\right] + b\right)$$

where $\phi(\cdot)$ denotes a frozen sentence encoder and $\sigma$ is the sigmoid function. Segments satisfying $s_i \ge \tau_{\text{gate}}$ are retained in the active prompt window, where $\tau_{\text{gate}} \in (0, 1)$ is the routing threshold.

## 3. Experiments

We evaluate ACR on three long-horizon benchmarks: **WebArena-Long**, **SWE-Bench-Multi**, and **ToolBench-50**. All models share the same base backbone and decoding temperature ($T = 0.2$).

| Method | WebArena-Long (%) | SWE-Bench-Multi (%) | Avg. Prompt Tokens |
| :--- | :---: | :---: | :---: |
| Full History | 48.2 | 39.6 | 28,400 |
| Sliding Window ($k=8$) | 41.5 | 33.1 | 9,200 |
| Periodic Summary | 44.8 | 36.4 | 11,800 |
| **ACR (Ours)** | **51.4** | **42.9** | **10,600** |

When varying the routing parameter $\lambda \in \{0.3, 0.5, 0.7\}$, we observe a smooth trade-off between token efficiency and success rate, with the default setting achieving a 62.7% reduction in average prompt tokens compared to Full History.

## 4. Discussion

ACR demonstrates that selective routing outperforms uniform truncation without requiring model fine-tuning. In future work, we plan to extend the router to multimodal tool traces and analyze latency overhead across different hardware backends.
