const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  console.log('🍪 Seeding CASA DELIGHTS database...');

  // 1. Roles & Permissions
  const roleDefs = [
    { name: 'SUPER_ADMIN', description: 'Full platform control', isSystem: true },
    { name: 'ADMIN', description: 'Store operations administrator', isSystem: true },
    { name: 'MANAGER', description: 'Catalog and marketing manager', isSystem: true },
    { name: 'OPS', description: 'Order fulfillment and shipping ops', isSystem: true },
    { name: 'SUPPORT', description: 'Customer support specialist', isSystem: true },
    { name: 'CUSTOMER', description: 'Storefront & mobile customer', isSystem: true },
  ];

  const roles = {};
  for (const r of roleDefs) {
    roles[r.name] = await prisma.role.upsert({
      where: { name: r.name },
      update: { description: r.description },
      create: r,
    });
  }

  const permDefs = [
    ['orders.read', 'orders'], ['orders.write', 'orders'],
    ['products.read', 'products'], ['products.write', 'products'],
    ['inventory.write', 'inventory'], ['customers.read', 'customers'],
    ['payments.refund', 'payments'], ['shipments.write', 'shipments'],
    ['coupons.write', 'coupons'], ['settings.write', 'settings'],
    ['users.write', 'users'], ['analytics.read', 'analytics'],
  ];

  for (const [code, module] of permDefs) {
    const perm = await prisma.permission.upsert({
      where: { code },
      update: {},
      create: { code, module, description: `Permission to ${code}` },
    });
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: roles.ADMIN.id, permissionId: perm.id } },
      update: {},
      create: { roleId: roles.ADMIN.id, permissionId: perm.id },
    });
  }

  // 2. Users (Admin + Demo Customers)
  const adminHash = await bcrypt.hash('CasaAdmin@2026', 12);
  const customerHash = await bcrypt.hash('CasaGuest@2026', 12);

  const adminUser = await prisma.user.upsert({
    where: { email: 'admin@casadelights.in' },
    update: {},
    create: {
      name: 'Aarav Kulkarni',
      email: 'admin@casadelights.in',
      phone: '+919820011223',
      passwordHash: adminHash,
      roleId: roles.SUPER_ADMIN.id,
    },
  });

  const customer1User = await prisma.user.upsert({
    where: { email: 'meera@casadelights.in' },
    update: {},
    create: {
      name: 'Meera Nair',
      email: 'meera@casadelights.in',
      phone: '+919820044556',
      passwordHash: customerHash,
      roleId: roles.CUSTOMER.id,
      customer: { create: { loyaltyPoints: 420 } },
    },
    include: { customer: true },
  });

  const customer2User = await prisma.user.upsert({
    where: { email: 'rohan@casadelights.in' },
    update: {},
    create: {
      name: 'Rohan Deshmukh',
      email: 'rohan@casadelights.in',
      phone: '+919811122334',
      passwordHash: customerHash,
      roleId: roles.CUSTOMER.id,
      customer: { create: { loyaltyPoints: 180 } },
    },
    include: { customer: true },
  });

  const c1 = customer1User.customer || (await prisma.customer.findUnique({ where: { userId: customer1User.id } }));
  const c2 = customer2User.customer || (await prisma.customer.findUnique({ where: { userId: customer2User.id } }));

  const existingAddr = await prisma.address.findFirst({ where: { customerId: c1.id } });
  const c1Addr =
    existingAddr ||
    (await prisma.address.create({
      data: {
        customerId: c1.id,
        label: 'Home',
        fullName: 'Meera Nair',
        phone: '9820044556',
        line1: '1402 Sea Breeze Residency, Bandra West',
        landmark: 'Near Pali Hill',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400050',
        isDefault: true,
      },
    }));

  // 3. Categories
  const categoryData = [
    {
      name: 'Signature Cookies',
      slug: 'signature-cookies',
      description: 'Thick, gooey, hand-scooped bakery classics baked to order in small batches.',
      imageUrl: '/images/choco-chunk.jpg',
      sortOrder: 1,
      isFeatured: true,
    },
    {
      name: 'Stuffed Delights',
      slug: 'stuffed-delights',
      description: 'Crisp golden edges wrapped around molten caramel, Biscoff, and cream cheese centers.',
      imageUrl: '/images/biscoff-swirl.jpg',
      sortOrder: 2,
      isFeatured: true,
    },
    {
      name: 'Luxury Gift Boxes',
      slug: 'gift-boxes',
      description: 'Gold-foiled rigid keepsake boxes crafted for celebrations and corporate gifting.',
      imageUrl: '/images/gift-box.jpg',
      sortOrder: 3,
      isFeatured: true,
    },
    {
      name: 'Brownies & Bars',
      slug: 'brownies-bars',
      description: 'Fudgy Belgian dark chocolate espresso brownies finished with toasted walnuts.',
      imageUrl: '/images/brownies-box.jpg',
      sortOrder: 4,
      isFeatured: true,
    },
  ];

  const categories = {};
  for (const cat of categoryData) {
    categories[cat.slug] = await prisma.category.upsert({
      where: { slug: cat.slug },
      update: cat,
      create: cat,
    });
  }

  // 4. Products (8 luxury SKUs using real generated photography)
  const productData = [
    {
      name: 'Belgian Dark Choco Chunk',
      slug: 'belgian-dark-choco-chunk',
      shortDesc: '70% single-origin dark chocolate chunks with Maldon sea salt on browned butter dough.',
      description:
        'Our signature bestseller crafted over a 48-hour cold fermentation. Every thick, golden-edged cookie is studded with puddles of 70% Belgian dark couverture chocolate and finished with flaky sea salt.',
      ingredients: 'Cultured browned butter, 70% Belgian dark chocolate, unbleached flour, muscovado sugar, Madagascar vanilla, Maldon sea salt.',
      allergens: 'Contains wheat, dairy, and soy lecithin.',
      shelfLife: '10 days airtight at room temperature',
      categorySlug: 'signature-cookies',
      basePrice: 449,
      compareAtPrice: 520,
      badge: 'Bestseller',
      isFeatured: true,
      isBestseller: true,
      image: '/images/choco-chunk.jpg',
      variants: [
        { name: 'Box of 4 (360g)', sku: 'CD-DCC-04', weightGrams: 360, price: 449, compareAtPrice: 520, stock: 85 },
        { name: 'Box of 6 (540g)', sku: 'CD-DCC-06', weightGrams: 540, price: 649, compareAtPrice: 749, stock: 64 },
        { name: 'Grand Tin of 12', sku: 'CD-DCC-12', weightGrams: 1080, price: 1199, compareAtPrice: 1399, stock: 28 },
      ],
    },
    {
      name: 'Salted Butterscotch Caramel',
      slug: 'salted-butterscotch-caramel',
      shortDesc: 'Toasted brown-butter dough draped in glossy house-made sea salt caramel.',
      description:
        'Slow-simmered amber caramel meets nutty caramelized butter in a soft, chewy cookie that melts with every bite. Finished with crisp sea salt crystals to balance the warmth.',
      ingredients: 'Brown butter, house caramel, roasted cane sugar, cream, wheat flour, flaky sea salt.',
      allergens: 'Contains wheat and dairy.',
      shelfLife: '10 days airtight',
      categorySlug: 'signature-cookies',
      basePrice: 479,
      compareAtPrice: 549,
      badge: 'Chef Pick',
      isFeatured: true,
      isBestseller: true,
      image: '/images/salted-caramel.jpg',
      variants: [
        { name: 'Box of 4 (360g)', sku: 'CD-SBC-04', weightGrams: 360, price: 479, compareAtPrice: 549, stock: 70 },
        { name: 'Box of 6 (540g)', sku: 'CD-SBC-06', weightGrams: 540, price: 689, compareAtPrice: 799, stock: 42 },
      ],
    },
    {
      name: 'Royal Pistachio & White Choco',
      slug: 'royal-pistachio-white-choco',
      shortDesc: 'Roasted Iranian pistachios folded with velvety ivory couverture chocolate.',
      description:
        'Delicately nutty and richly indulgent. We roast whole pistachios in small batches before folding them into vanilla-bean dough alongside creamy caramelized white chocolate chunks.',
      ingredients: 'Roasted pistachios, ivory chocolate, cultured butter, organic flour, pure vanilla bean paste.',
      allergens: 'Contains tree nuts (pistachio), wheat, dairy.',
      shelfLife: '10 days airtight',
      categorySlug: 'signature-cookies',
      basePrice: 529,
      compareAtPrice: 599,
      badge: 'Limited',
      isFeatured: true,
      isBestseller: true,
      image: '/images/pistachio-cookie.jpg',
      variants: [
        { name: 'Box of 4 (360g)', sku: 'CD-RPW-04', weightGrams: 360, price: 529, compareAtPrice: 599, stock: 50 },
        { name: 'Box of 6 (540g)', sku: 'CD-RPW-06', weightGrams: 540, price: 749, compareAtPrice: 849, stock: 22 },
      ],
    },
    {
      name: 'Crimson Red Velvet Stuffed',
      slug: 'crimson-red-velvet-stuffed',
      shortDesc: 'Cocoa-kissed red velvet shell oozing with whipped vanilla cream cheese.',
      description:
        'A dramatic dessert centerpiece with subtle Dutch-process cocoa notes and a generous chilled core of tangy cream cheese frosting that softens to perfection when warmed.',
      ingredients: 'Dutch-process cocoa, cream cheese, buttermilk, cultured butter, white chocolate chips, flour.',
      allergens: 'Contains wheat and dairy.',
      shelfLife: '6 days refrigerated',
      categorySlug: 'stuffed-delights',
      basePrice: 499,
      compareAtPrice: 560,
      badge: 'New',
      isFeatured: true,
      isBestseller: true,
      image: '/images/red-velvet.jpg',
      variants: [
        { name: 'Box of 4 (400g)', sku: 'CD-CRV-04', weightGrams: 400, price: 499, compareAtPrice: 560, stock: 45 },
        { name: 'Box of 6 (600g)', sku: 'CD-CRV-06', weightGrams: 600, price: 719, compareAtPrice: 820, stock: 30 },
      ],
    },
    {
      name: 'Caramelized Biscoff Swirl',
      slug: 'caramelized-biscoff-swirl',
      shortDesc: 'Spiced speculoos cookie core topped with a golden Biscoff swirl & crumble.',
      description:
        'Warm cinnamon, clove, and toasted caramel notes come together in our thickest stuffed cookie. Generously filled with creamy cookie butter and crowned with crunchy speculoos shards.',
      ingredients: 'Speculoos cookie butter, cinnamon, dark brown sugar, browned butter, wheat flour.',
      allergens: 'Contains wheat, dairy, soy.',
      shelfLife: '10 days airtight',
      categorySlug: 'stuffed-delights',
      basePrice: 489,
      compareAtPrice: 560,
      badge: 'Fan Favorite',
      isFeatured: true,
      isBestseller: true,
      image: '/images/biscoff-swirl.jpg',
      variants: [
        { name: 'Box of 4 (400g)', sku: 'CD-CBS-04', weightGrams: 400, price: 489, compareAtPrice: 560, stock: 62 },
        { name: 'Box of 6 (600g)', sku: 'CD-CBS-06', weightGrams: 600, price: 699, compareAtPrice: 799, stock: 8 }, // low stock alert demo
      ],
    },
    {
      name: 'The Heritage Gift Assortment',
      slug: 'heritage-gift-assortment',
      shortDesc: 'Deep chocolate & gold-foil rigid keepsake box with 6 signature artisanal cookies.',
      description:
        'Curated for weddings, festive gifting, and corporate gestures. Includes 1 each of Belgian Dark Choco Chunk, Salted Caramel, Pistachio White Choco, Red Velvet, Biscoff Swirl, and Espresso Choco.',
      ingredients: 'Assorted artisanal cookie collection. 100% eggless and preservative-free.',
      allergens: 'Contains wheat, dairy, soy, and tree nuts.',
      shelfLife: '8 days airtight',
      categorySlug: 'gift-boxes',
      basePrice: 899,
      compareAtPrice: 1099,
      badge: 'Luxury Gift',
      isFeatured: true,
      isBestseller: true,
      image: '/images/gift-box.jpg',
      variants: [
        { name: 'Assorted Box of 6', sku: 'CD-HGA-06', weightGrams: 580, price: 899, compareAtPrice: 1099, stock: 40 },
        { name: 'Grand Box of 12', sku: 'CD-HGA-12', weightGrams: 1160, price: 1699, compareAtPrice: 1999, stock: 18 },
      ],
    },
    {
      name: 'Espresso Walnut Fudge Brownies',
      slug: 'espresso-walnut-fudge-brownies',
      shortDesc: 'Dense, glossy dark chocolate brownies infused with fresh arabica espresso.',
      description:
        'Crackly paper-thin tops give way to molten fudgy dark chocolate layered with single-origin espresso and toasted Kashmir walnuts. Lightly dusted with cocoa and subtle gold accent.',
      ingredients: '70% dark chocolate, arabica espresso, toasted walnuts, cultured butter, cocoa powder, cane sugar.',
      allergens: 'Contains wheat, dairy, walnuts.',
      shelfLife: '7 days airtight',
      categorySlug: 'brownies-bars',
      basePrice: 549,
      compareAtPrice: 629,
      badge: 'Rich Cocoa',
      isFeatured: true,
      isBestseller: false,
      image: '/images/brownies-box.jpg',
      variants: [
        { name: 'Box of 4 Squares', sku: 'CD-EWB-04', weightGrams: 380, price: 549, compareAtPrice: 629, stock: 38 },
        { name: 'Box of 8 Squares', sku: 'CD-EWB-08', weightGrams: 760, price: 999, compareAtPrice: 1149, stock: 20 },
      ],
    },
    {
      name: 'Midnight Cocoa Tasting Flight',
      slug: 'midnight-cocoa-tasting-flight',
      shortDesc: 'Curated tasting trio uniting our hero dark chocolate cookies & fudge brownies.',
      description:
        'An elevated evening pairing crafted for true chocolate connoisseurs. Presented in our signature espresso box with gold satin ribbon and tasting note card.',
      ingredients: 'Belgian dark couverture, cocoa butter, arabica espresso, brown butter, flaky sea salt.',
      allergens: 'Contains wheat, dairy, soy, tree nuts.',
      shelfLife: '7 days airtight',
      categorySlug: 'gift-boxes',
      basePrice: 1249,
      compareAtPrice: 1450,
      badge: 'Curated',
      isFeatured: false,
      isBestseller: true,
      image: '/images/hero-cookies.jpg',
      variants: [
        { name: 'Signature Flight (8 pcs)', sku: 'CD-MCF-08', weightGrams: 740, price: 1249, compareAtPrice: 1450, stock: 7 }, // low stock demo
      ],
    },
  ];

  const createdProducts = {};
  for (const p of productData) {
    const existing = await prisma.product.findUnique({ where: { slug: p.slug } });
    if (existing) {
      createdProducts[p.slug] = await prisma.product.findUnique({
        where: { id: existing.id },
        include: { variants: true },
      });
      continue;
    }

    createdProducts[p.slug] = await prisma.product.create({
      data: {
        name: p.name,
        slug: p.slug,
        shortDesc: p.shortDesc,
        description: p.description,
        ingredients: p.ingredients,
        allergens: p.allergens,
        shelfLife: p.shelfLife,
        categoryId: categories[p.categorySlug].id,
        basePrice: p.basePrice,
        compareAtPrice: p.compareAtPrice,
        badge: p.badge,
        isFeatured: p.isFeatured,
        isBestseller: p.isBestseller,
        isEggless: true,
        ratingAvg: 4.9,
        ratingCount: 2,
        images: {
          create: [{ url: p.image, altText: p.name, isPrimary: true, sortOrder: 0 }],
        },
        variants: {
          create: p.variants.map((v) => ({
            name: v.name,
            sku: v.sku,
            weightGrams: v.weightGrams,
            price: v.price,
            compareAtPrice: v.compareAtPrice,
            inventory: {
              create: { quantity: v.stock, lowStockThreshold: 10 },
            },
          })),
        },
      },
      include: { variants: true },
    });
  }

  // 5. Coupons
  const coupons = [
    { code: 'CASA15', description: '15% off your first luxury cookie order', discountType: 'PERCENTAGE', discountValue: 15, minOrderValue: 599, maxDiscount: 300 },
    { code: 'GOLD200', description: 'Flat ₹200 off orders above ₹1,499', discountType: 'FIXED', discountValue: 200, minOrderValue: 1499 },
    { code: 'SWEET10', description: '10% off gift boxes & assortments', discountType: 'PERCENTAGE', discountValue: 10, minOrderValue: 799, maxDiscount: 250 },
  ];
  for (const c of coupons) {
    await prisma.coupon.upsert({ where: { code: c.code }, update: {}, create: c });
  }

  // 6. Banners
  if ((await prisma.banner.count()) === 0) {
    await prisma.banner.createMany({
      data: [
        {
          title: 'Crafted in Small Batches. Baked to Melt.',
          subtitle: 'Artisanal eggless cookies made with cultured browned butter, 70% Belgian chocolate, and flaky sea salt.',
          ctaText: 'Shop Signature Collection',
          ctaLink: '/shop',
          imageUrl: '/images/hero-cookies.jpg',
          placement: 'HERO',
          sortOrder: 1,
        },
        {
          title: 'The Heritage Gift Collection',
          subtitle: 'Gold-foiled keepsake boxes curated for unforgettable celebrations.',
          ctaText: 'Explore Gift Boxes',
          ctaLink: '/shop?category=gift-boxes',
          imageUrl: '/images/gift-box.jpg',
          placement: 'PROMO',
          sortOrder: 2,
        },
        {
          title: 'Fresh Out of the Oven',
          subtitle: 'Flat 15% off your first app order with code CASA15',
          ctaText: 'Order Now',
          ctaLink: '/shop',
          imageUrl: '/images/biscoff-swirl.jpg',
          placement: 'APP_HOME',
          sortOrder: 1,
        },
      ],
    });
  }

  // 7. Reviews
  const reviewEntries = [
    { slug: 'belgian-dark-choco-chunk', customerId: c1.id, rating: 5, title: 'Pure luxury in every bite', comment: 'The sea salt over warm 70% dark chocolate chunks tastes like a Parisian patisserie. Arrived impeccably packed!' },
    { slug: 'heritage-gift-assortment', customerId: c1.id, rating: 5, title: 'Stunned my entire family', comment: 'The chocolate-and-gold gift box looked heirloom quality and every single cookie stayed soft and gooey.' },
    { slug: 'royal-pistachio-white-choco', customerId: c2.id, rating: 5, title: 'Unmatched pistachio flavor', comment: 'Not overly sweet, deeply nutty, and the white chocolate pools are divine with evening coffee.' },
    { slug: 'caramelized-biscoff-swirl', customerId: c2.id, rating: 5, title: 'Obsessed with the molten center', comment: 'Warm it for 15 seconds and the Biscoff core is heavenly. Ordering the box of 6 every weekend.' },
  ];
  for (const r of reviewEntries) {
    const p = createdProducts[r.slug];
    if (!p) continue;
    await prisma.review.upsert({
      where: { productId_customerId: { productId: p.id, customerId: r.customerId } },
      update: {},
      create: {
        productId: p.id,
        customerId: r.customerId,
        rating: r.rating,
        title: r.title,
        comment: r.comment,
        isVerified: true,
        isApproved: true,
      },
    });
  }

  // 8. Seed Sample Orders for Analytics Dashboard
  if ((await prisma.order.count()) === 0) {
    const p1 = createdProducts['belgian-dark-choco-chunk'];
    const p2 = createdProducts['heritage-gift-assortment'];
    const p3 = createdProducts['royal-pistachio-white-choco'];
    const sampleDefs = [
      { daysAgo: 12, status: 'DELIVERED', paymentStatus: 'CAPTURED', paymentMethod: 'RAZORPAY', product: p1, qty: 2, orderNo: 'CD-261209-A1B2C3' },
      { daysAgo: 9, status: 'DELIVERED', paymentStatus: 'CAPTURED', paymentMethod: 'RAZORPAY', product: p2, qty: 1, orderNo: 'CD-261212-D4E5F6' },
      { daysAgo: 5, status: 'SHIPPED', paymentStatus: 'CAPTURED', paymentMethod: 'RAZORPAY', product: p3, qty: 2, orderNo: 'CD-261216-G7H8I9' },
      { daysAgo: 2, status: 'PREPARING', paymentStatus: 'CAPTURED', paymentMethod: 'RAZORPAY', product: p2, qty: 2, orderNo: 'CD-261219-J1K2L3' },
      { daysAgo: 0, status: 'CONFIRMED', paymentStatus: 'PENDING', paymentMethod: 'COD', product: p1, qty: 1, orderNo: 'CD-261221-M4N5O6' },
    ];

    for (const s of sampleDefs) {
      const v = s.product.variants[0];
      const lineTotal = Number(v.price) * s.qty;
      const createdAt = new Date(Date.now() - s.daysAgo * 24 * 60 * 60 * 1000);
      const order = await prisma.order.create({
        data: {
          orderNumber: s.orderNo,
          customerId: c1.id,
          addressId: c1Addr.id,
          shippingAddress: {
            fullName: c1Addr.fullName,
            phone: c1Addr.phone,
            line1: c1Addr.line1,
            city: c1Addr.city,
            state: c1Addr.state,
            pincode: c1Addr.pincode,
            country: 'India',
          },
          status: s.status,
          paymentMethod: s.paymentMethod,
          paymentStatus: s.paymentStatus,
          subtotal: lineTotal,
          discountAmount: 0,
          shippingAmount: lineTotal >= 999 ? 0 : 79,
          taxAmount: Math.round((lineTotal * 5) / 105),
          totalAmount: lineTotal + (lineTotal >= 999 ? 0 : 79),
          createdAt,
          items: {
            create: [
              {
                productId: s.product.id,
                variantId: v.id,
                productName: s.product.name,
                variantName: v.name,
                sku: v.sku,
                unitPrice: v.price,
                quantity: s.qty,
                taxPercent: 5,
                taxAmount: Math.round((lineTotal * 5) / 105),
                totalPrice: lineTotal,
              },
            ],
          },
        },
      });

      if (s.paymentMethod === 'RAZORPAY') {
        await prisma.payment.create({
          data: {
            orderId: order.id,
            provider: 'RAZORPAY',
            providerOrderId: `order_seed_${s.orderNo}`,
            providerPaymentId: `pay_seed_${s.orderNo}`,
            amount: order.totalAmount,
            status: 'CAPTURED',
            method: 'upi',
            createdAt,
          },
        });
      }

      if (s.status === 'SHIPPED' || s.status === 'DELIVERED') {
        await prisma.shipment.create({
          data: {
            orderId: order.id,
            awbCode: `AWB${s.orderNo.slice(-6)}`,
            courierName: 'BlueDart Express',
            status: s.status === 'DELIVERED' ? 'DELIVERED' : 'IN_TRANSIT',
            shippingRate: 79,
            trackingUrl: `https://shiprocket.co/tracking/AWB${s.orderNo.slice(-6)}`,
            events: {
              create: [
                { status: 'AWB_ASSIGNED', location: 'Mumbai Bakery Hub', description: 'Package picked up by BlueDart Express' },
                ...(s.status === 'DELIVERED'
                  ? [{ status: 'DELIVERED', location: 'Bandra West, Mumbai', description: 'Delivered to recipient' }]
                  : []),
              ],
            },
          },
        });
      }
    }
  }

  // 9. Campaigns & Application Settings
  if ((await prisma.campaign.count()) === 0) {
    await prisma.campaign.createMany({
      data: [
        { name: 'Festive Gold Box Launch', channel: 'EMAIL', subject: 'Unwrap our new Heritage Keepsake Box', content: 'Early access for our prized Casa Delights members with code SWEET10.', audience: 'ALL_CUSTOMERS', status: 'SENT', sentCount: 1240, openRate: 46.8 },
        { name: 'Weekend Warm Cookie Push', channel: 'PUSH', subject: 'Fresh batches cooling right now', content: 'Order by 4 PM for same-day Mumbai dispatch.', audience: 'REPEAT_BUYERS', status: 'SCHEDULED', sentCount: 0, openRate: 0 },
      ],
    });
  }

  const settings = [
    { key: 'store_name', value: 'CASA DELIGHTS', group: 'general', isPublic: true },
    { key: 'store_tagline', value: 'Artisanal Homemade Cookies & Luxury Bakery', group: 'general', isPublic: true },
    { key: 'support_email', value: 'concierge@casadelights.in', group: 'general', isPublic: true },
    { key: 'support_phone', value: '+91 22 4890 2211', group: 'general', isPublic: true },
    { key: 'free_shipping_threshold', value: 999, group: 'shipping', isPublic: true },
    { key: 'default_shipping_fee', value: 79, group: 'shipping', isPublic: true },
    { key: 'cod_enabled', value: true, group: 'payments', isPublic: true },
    { key: 'cod_fee', value: 0, group: 'payments', isPublic: true },
    { key: 'website_announcement', value: 'Complimentary express shipping on orders above ₹999 · Use code CASA15 for 15% off', group: 'website', isPublic: true },
    { key: 'mobile_min_version', value: '1.0.0', group: 'mobile', isPublic: true },
    { key: 'mobile_maintenance', value: false, group: 'mobile', isPublic: true },
  ];
  for (const st of settings) {
    await prisma.applicationSetting.upsert({
      where: { key: st.key },
      update: {},
      create: st,
    });
  }

  await prisma.auditLog.create({
    data: {
      userId: adminUser.id,
      action: 'SEED_DATABASE',
      entity: 'System',
      details: { message: 'Initial Casa Delights seed completed' },
    },
  });

  console.log('✅ Seed complete!');
  console.log('   Admin login:    admin@casadelights.in / CasaAdmin@2026');
  console.log('   Customer login: meera@casadelights.in / CasaGuest@2026');
}

main()
  .catch((err) => {
    console.error('Seed error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
