**Implementation details in the pre-training, mid-training and supervised fine-tuning stages.**

| Configuration | Pre-Training | Mid-Training | Supervised Fine-Tuning |
| :--- | ---: | ---: | ---: |
| Resolution | $256^{2} - 1{,}024^{2}$ | $256^{2} - 2{,}048^{2}$ | $256^{2} - 2{,}048^{2}$ |
| Optimizer | AdamW |  |  |
| Optimizer hyperparameters | $\beta_{1} = 0.9,\ \beta_{2} = 0.999,\ eps = 1e^{-8}$ |  |  |
| Learning rate schedule | cosine with min lr | cosine with min lr | cosine decay |
| Peak learning rate | $8e^{-4}$ | $4e^{-5}$ | $5e^{-5}$ |
| Min learning rate ratio | 0.05 | 0.1 | -- |
| Weight decay | -- | 0.01 | -- |
| Training steps | 190k | 50k | 6k |
| Warm-up steps | 2k | 200 | 200 |
| Max sample length | 8,192 | 8,192 | 8,192 |
| Global batch size | 2,560 | 1,200 | 650 |
| Text-only ratio | 0.3 | 0.3 | -- |
| Numerical precision | bfloat16 |  |  |

> A merged row applies to all three stages.
