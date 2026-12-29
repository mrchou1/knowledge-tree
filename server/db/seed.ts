import type { DatabaseSync } from 'node:sqlite';
import { nowIso } from './client.js';

export function seedIfEmpty(db: DatabaseSync): void {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM trees').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const now = nowIso();
  const twoWeeksLater = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10);
  const treeId = 'tree_demo_cooking';

  const stageStates = {
    roots: 'verified',
    soil: 'verified',
    trunk: 'in_progress',
    branches: 'in_progress',
    sun: 'in_progress',
    leaves: 'in_progress',
    pruning: 'in_progress',
  };

  db.prepare(
    `INSERT INTO trees (
      id, title, topic, root_goal, root_deadline, root_project,
      root_stuck_points_json, current_stage, stage_states_json,
      cycle_count, created_at, updated_at, last_active_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    treeId,
    '烹饪的第一性原理（示例树）',
    '家庭烹饪',
    `我学烹饪，是为了能在 ${twoWeeksLater} 前不看菜谱稳定做出 3 道餐厅级家常菜。`,
    twoWeeksLater,
    '周末请朋友来家里吃一顿三菜晚餐：焦香牛排、蒜香意面、嫩滑煎鸡胸。',
    JSON.stringify([
      '为什么肉下锅老是出水、煎不出焦香外壳？',
      '盐应该什么时候放才入味又不会把菜杀出太多水？',
      '没有切开肉之前，怎么准确判断中心刚好熟透而不柴？',
    ]),
    'trunk',
    JSON.stringify(stageStates),
    1,
    now,
    now,
    now,
  );

  // Trunk nodes (3 foundational concepts)
  const insertNode = db.prepare(
    `INSERT INTO nodes (
      id, tree_id, parent_id, node_type, title, summary, example,
      mastery, sort_order, this_week_focus, feynman_transcript,
      feynman_feedback, feynman_passed, next_review_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insertNode.run(
    'node_trunk_heat',
    treeId,
    null,
    'trunk',
    '热的作用',
    '热量不仅把食物变熟，更决定水分蒸发速度与美拉德反应（140°C 以上才产生焦香）。水在 100°C 会锁住温度，表面有水就永远煎不焦。',
    '湿漉漉的牛排下锅只能“煮”成灰白色；擦干表面水分，锅热油薄，30 秒就能激出焦褐外壳。',
    'solid',
    1,
    1,
    '热不只是把菜弄熟，关键是水分超过100度蒸发完之前，表面温度上不去，就出不了美拉德反应的焦香味。所以要焦香就得控水和给够热量。',
    '解释非常到位！精准抓住了 100°C 水分沸点与 140°C 美拉德反应之间的温度门槛，可以进入下一概念。',
    1,
    new Date(Date.now() + 7 * 86400_000).toISOString(),
    now,
    now,
  );

  insertNode.run(
    'node_trunk_salt',
    treeId,
    null,
    'trunk',
    '盐的作用',
    '盐不只是增加咸味，它通过渗透压改变食材水分分布，同时放大食材原本的鲜甜香，抑制苦味。时机不同，效果完全相反。',
    '提前 40 分钟给牛排撒盐，渗出的水会重新被溶解的肌原纤维吸收，反而更嫩；而炒青菜提前加盐则会塌软出水。',
    'solid',
    2,
    1,
    '盐有两个作用，一是放大鲜味压住苦味，二是通过渗透压影响出水。大块肉提前放盐反而锁水，青菜太早放盐就蔫了。',
    '核心原理准确，举例对比非常清晰，已经过关！',
    1,
    new Date(Date.now() + 5 * 86400_000).toISOString(),
    now,
    now,
  );

  insertNode.run(
    'node_trunk_doneness',
    treeId,
    null,
    'trunk',
    '如何判断食物熟没熟',
    '“熟”本质上是内部蛋白质变性或淀粉糊化达到目标温度，而且食物离火后仍会靠余温继续升温 3–5°C（Carryover Cooking）。',
    '鸡胸肉中心到 74°C 就安全且多汁，等到肉完全变白硬邦邦时其实已经超过 85°C 过熟发柴了。',
    'partial',
    3,
    1,
    '',
    '',
    0,
    now,
    now,
    now,
  );

  // Branch nodes (4 decomposable modules)
  insertNode.run(
    'node_branch_heat_ctrl',
    treeId,
    'node_trunk_heat',
    'branch',
    '锅具预热与控温',
    '掌握铸铁锅/不锈钢锅的水滴测温法、油烟点选择与离火控温节奏。',
    '依赖：树干「热的作用」',
    'solid',
    1,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  insertNode.run(
    'node_branch_seasoning',
    treeId,
    'node_trunk_salt',
    'branch',
    '分层调味与盐的时机',
    '在不同烹饪阶段（腌制、下锅、出锅前）分层放盐，最后用酸（柠檬/醋）提亮风味。',
    '依赖：树干「盐的作用」',
    'partial',
    2,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  insertNode.run(
    'node_branch_temp',
    treeId,
    'node_trunk_doneness',
    'branch',
    '蛋白质核心温度与静置',
    '使用探针温度计建立手感，掌握鸡肉、牛排、鱼肉的理想离火温度与静置时间。',
    '依赖：树干「如何判断食物熟没熟」· 本周最优先攻克',
    'none',
    3,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  insertNode.run(
    'node_branch_prep',
    treeId,
    null,
    'branch',
    '备菜动线（Mise en Place）',
    '下锅前完成切配、擦干水分与酱汁预调，避免开火后手忙脚乱导致糊锅。',
    '依赖：全局流程支撑',
    'partial',
    4,
    0,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  // Sun nodes (classic book + expert plan)
  insertNode.run(
    'node_sun_book_1',
    treeId,
    null,
    'sun_book',
    '《盐、脂肪、酸、热量》— Samin Nosrat',
    '不教死板菜谱，专门讲透烹饪的四大底层杠杆，配图直观。',
    '读完仍未搞懂的卡点：家用燃气灶火力偏小，厚切牛排怎样兼顾外壳焦脆和内部五分熟？',
    'partial',
    1,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  insertNode.run(
    'node_sun_expert_1',
    treeId,
    null,
    'sun_expert',
    '西餐私厨朋友（约聊 15 分钟）',
    '请教书本上写不清楚的家用灶具实战替代方案与常见翻车点。',
    '核心问题：1. 家用锅煎厚牛排，反煎法和正煎法哪种容错率更高？2. 你最推荐初学者先练熟哪一个基础动作？',
    'none',
    2,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  // Leaf nodes (attached strictly to trunks/branches!)
  insertNode.run(
    'node_leaf_1',
    treeId,
    'node_trunk_salt',
    'leaf',
    '煮意面的水要提前加足盐（如海水般微咸）',
    '意面本身无味，煮面过程是唯一能让盐分渗入面芯的窗口，出锅后光靠拌酱只能挂在表面。',
    '1 升水配约 10 克盐，水沸后再下盐和面。',
    'solid',
    1,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  insertNode.run(
    'node_leaf_2',
    treeId,
    'node_trunk_heat',
    'leaf',
    '肉下锅前必须用厨房纸按干表面水分',
    '表面水分会吸收大量汽化热并把温度死锁在 100°C，擦干才能在几秒内跨过 140°C 美拉德门槛。',
    '牛排、鸡胸、豆腐下锅煎前都适用。',
    'solid',
    2,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  insertNode.run(
    'node_leaf_3',
    treeId,
    'node_branch_temp',
    'leaf',
    '鸡胸肉中心温度到 74°C（165°F）即熟',
    '70–72°C 离火利用余温攀升到 74°C，既安全杀菌又保留大量汁水，彻底告别橡皮口感。',
    '用速读探针插在最厚处中心测量。',
    'partial',
    3,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  insertNode.run(
    'node_leaf_4',
    treeId,
    'node_branch_temp',
    'leaf',
    '煎完牛排静置 5 分钟再切',
    '高温下肌肉纤维紧绷、肉汁被挤向中心，静置让纤维重新舒张并使内部温度均匀，切开不流一盘血水。',
    '放在温热盘子上，不用盖死盖子以免蒸汽软化脆壳。',
    'partial',
    4,
    1,
    '',
    '',
    0,
    null,
    now,
    now,
  );

  // Soil sparks
  const insertSoil = db.prepare(
    `INSERT INTO soil_sparks (
      id, tree_id, topic, summary, surprising_fact, connection_note, status, sprouted_tree_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insertSoil.run(
    'soil_demo_1',
    treeId,
    '美拉德反应与咖啡烘焙',
    '牛排焦香、烤面包表皮与中度烘焙咖啡豆的香气，底层竟是同一种氨基酸与还原糖的高温反应。',
    '超过 180°C 后美拉德反应会转入苦涩焦化，所以煎牛排和烘咖啡都在抢那 40°C 的黄金窗口。',
    '可以类比：把控温想成“精准落在反应窗口”，而不是“火越大越香”。',
    'saved',
    null,
    now,
  );

  insertSoil.run(
    'soil_demo_2',
    treeId,
    '铸铁锅的比热容与储热',
    '同样开中火，薄铁锅下肉立刻降温变水煮，厚铸铁锅像电池一样存着热量，下肉后温度几乎不掉。',
    '专业厨房选锅不只看导热快慢（铜/铝快），煎肉更看重热容量（蓄热稳）。',
    '就像电源稳压器：系统热容越大，外部冷食材带来的冲击波动越小。',
    'saved',
    null,
    now,
  );

  insertSoil.run(
    'soil_global_1',
    null,
    '复利与火箭方程的指数规律',
    '投资里的长期复利、生物种群爆发和齐奥尔科夫斯基火箭燃料比，都受同一个指数曲线支配。',
    '火箭每多带 1 公斤载荷，所需燃料不是线性增加而是指数暴涨——这就是马斯克死磕轻量化的数学原因。',
    '跨界土壤种子：未来可以种一棵《第一性原理与指数思维》知识树。',
    'saved',
    null,
    now,
  );

  // Pruning records (1 resolved, 1 open so the red pruning zone lights up!)
  const insertPrune = db.prepare(
    `INSERT INTO pruning_records (
      id, tree_id, node_id, source, before_text, critique_raw,
      weakness_summary, verify_method, after_text, resolved, created_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insertPrune.run(
    'prune_demo_1',
    treeId,
    'node_trunk_heat',
    'ai_redteam',
    '煎牛排要先用超高大火把两面瞬间封边，这样才能把肉汁锁在里面不流失。',
    '这是厨房最流传广泛的迷思之一！高温焦壳并不能防水锁汁，真正决定多汁程度的是中心最终温度是否过高，以及出锅后有没有静置。',
    '误把“美拉德增香”当成了“物理封水锁汁”',
    '把两块同等厚度牛排一块先大火煎后低温烤，一块先低温慢烤再高温上色（反煎），称重对比失水率即可自证。',
    '高温煎表面是为了在 140°C+ 产生焦香外壳（风味），而保留肉汁靠的是控制中心温度不过熟 + 离火静置。',
    1,
    now,
    now,
  );

  insertPrune.run(
    'prune_demo_2',
    treeId,
    'node_trunk_salt',
    'human_feedback',
    '炒菜和煎肉为了防止出水变柴，一律都应该等到最后快出锅时再撒盐。',
    '朋友反馈：你煎那块厚牛排最后才撒盐，结果外面咸里面完全没味！厚肉要提前 40 分钟以上撒盐，出水后它自己会再吸回去的。',
    '把“绿叶青菜晚放盐”的规则错误泛化到了“厚切肉类”上',
    '切两块一样的鸡胸，一块提前 45 分钟撒盐放冰箱，一块下锅前才撒，煎熟后切开对比内部入味度与嫩度。',
    '',
    0,
    now,
    null,
  );
}
